import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// Growth managers and handing a page over (Tim, 21 Dec, point 123).

const go = vi.fn();
const toast = vi.fn();
const apiRequest = vi.fn();
const refreshUser = vi.fn().mockResolvedValue(null);
let signedIn = true;
let answers: Record<string, unknown> = {};
let client: QueryClient;
vi.mock('wouter', () => ({
  useLocation: () => ['/growth', go],
  useRoute: () => [true, { token: 'tok' }],
  Link: ({ children, href }: any) => <a href={href}>{children}</a>,
}));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ isAuthenticated: signedIn, isLoading: false, user: signedIn ? { email: 'owner@x.test' } : null, refreshUser }) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('@/components/navigation', () => ({ default: () => null }));
vi.mock('@/components/SharedPhotoUpload', () => ({ SharedPhotoUpload: () => null, PhotoPreview: () => null }));
vi.mock('@/lib/queryClient', () => ({
  apiRequest: (...args: unknown[]) => apiRequest(...args),
  readableError: (error: any) => error?.message ?? 'Error',
  queryClient: { invalidateQueries: vi.fn().mockResolvedValue(undefined), removeQueries: vi.fn() },
}));

import GrowthPartnersPage from '../pages/growth-partners';
import ClaimPage from '../pages/claim-page';
import { buildProfileMenu } from '../lib/profileMenu';

const row = (over: Record<string, unknown>) => ({
  key: 'venue:v1', kind: 'venue', listingId: 'l1', venueId: 'v1', name: 'Cafe Noord', city: 'Amsterdam', photoUrl: null, status: 'live', unclaimed: true,
  ownerName: null, setUpBy: 'Eva', contactEmail: null, invitedAt: null, claimPath: '/claim/tok', publicPath: '/v/cafe-noord', createdAt: null, ...over,
});

const show = (page: JSX.Element) => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: async ({ queryKey }) => {
    const answer = answers[queryKey.filter((part) => typeof part === 'string').join('/')];
    if (answer instanceof Error) throw answer;
    return answer;
  } } } });
  return render(<QueryClientProvider client={client}>{page}</QueryClientProvider>);
};

beforeEach(() => {
  signedIn = true;
  for (const mock of [go, toast, apiRequest]) mock.mockReset();
  apiRequest.mockResolvedValue({ json: async () => ({ message: 'The link is on its way to owner@x.test.' }) });
  answers = {
    '/api/growth/partners': {
      cities: ['Amsterdam'],
      items: [row({}), row({ key: 'venue:v2', listingId: null, venueId: 'v2', name: 'Raro', unclaimed: false, ownerName: 'Rosa', setUpBy: null, claimPath: null }), row({ key: 'community:c1', kind: 'community', listingId: 'l2', venueId: null, name: 'Noord Runners' })],
    },
    '/api/claim/tok': { status: 'open', kind: 'venue', name: 'Cafe Noord', city: 'Amsterdam', photoUrl: null, setUpBy: 'Eva', home: '/venue-dashboard' },
  };
});

describe('Partners page', () => {
  it('lists the city per kind; only a page without an owner can be changed', async () => {
    show(<GrowthPartnersPage />);
    const open = await screen.findByTestId('partner-venue:v1');
    expect(screen.getByTestId('growth-title').textContent).toBe('Partners in Amsterdam');
    expect(open.textContent).toContain('No owner yet');
    expect(within(open).getByTestId('button-hand-over-venue:v1')).toBeTruthy();
    const owned = screen.getByTestId('partner-venue:v2');
    expect(owned.textContent).toContain('Owner: Rosa');
    expect(within(owned).queryByTestId('button-edit-venue:v2')).toBeNull();
    expect(within(owned).queryByTestId('button-hand-over-venue:v2')).toBeNull();
    fireEvent.click(screen.getByTestId('tab-growth-community'));
    expect(screen.getByTestId('partner-community:c1')).toBeTruthy();
    expect(screen.queryByTestId('partner-venue:v1')).toBeNull();
  });

  it('edits a venue in the venue form', async () => {
    show(<GrowthPartnersPage />);
    fireEvent.click(await screen.findByTestId('button-edit-venue:v1'));
    expect(go).toHaveBeenCalledWith('/venues/new?edit=v1&from=growth');
  });

  it('mails the link, and asks once more before moving a page to an account', async () => {
    show(<GrowthPartnersPage />);
    fireEvent.click(await screen.findByTestId('button-hand-over-venue:v1'));
    expect((screen.getByTestId('input-claim-link') as HTMLInputElement).value).toContain('/claim/tok');
    fireEvent.click(screen.getByTestId('button-hand-over-invite'));
    expect(screen.getByTestId('hand-over-error').textContent).toContain('email address');
    fireEvent.change(screen.getByTestId('input-hand-over-email'), { target: { value: 'owner@x.test' } });
    fireEvent.click(screen.getByTestId('button-hand-over-assign'));
    expect(apiRequest).not.toHaveBeenCalled();
    expect(screen.getByTestId('button-hand-over-assign').textContent).toContain('Yes, move it to owner@x.test now');
    fireEvent.click(screen.getByTestId('button-hand-over-invite'));
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('POST', '/api/growth/listings/l1/invite', { email: 'owner@x.test' }));
  });

  it('starts a venue and goes on in the venue form', async () => {
    apiRequest.mockResolvedValue({ json: async () => ({ id: 'l9', venueId: 'v9' }) });
    show(<GrowthPartnersPage />);
    fireEvent.click(await screen.findByTestId('button-add-partner'));
    fireEvent.click(screen.getByTestId('button-save-partner'));
    expect(screen.getByRole('alert').textContent).toBe('Fill in the name');
    fireEvent.change(screen.getByTestId('input-partner-name'), { target: { value: 'New Cafe' } });
    fireEvent.click(screen.getByTestId('button-save-partner'));
    await waitFor(() => expect(go).toHaveBeenCalledWith('/venues/new?edit=v9&from=growth'));
    expect(apiRequest.mock.calls[0][2]).toMatchObject({ kind: 'venue', name: 'New Cafe', city: 'Amsterdam', venueType: 'daytime' });
  });

  it('tells everybody else what this page is', async () => {
    answers['/api/growth/partners'] = new Error('403: {"message":"Only a growth manager can do this"}');
    show(<GrowthPartnersPage />);
    expect((await screen.findByTestId('growth-no-access')).textContent).toContain('This page is for growth managers');
  });
});

describe('Claim page', () => {
  it('takes the page over after agreeing to the terms, then opens the dashboard', async () => {
    apiRequest.mockResolvedValue({ json: async () => ({ home: '/venue-dashboard', name: 'Cafe Noord' }) });
    show(<ClaimPage />);
    expect((await screen.findByTestId('claim-name')).textContent).toBe('Cafe Noord');
    expect((screen.getByTestId('claim-take') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId('claim-terms'));
    fireEvent.click(screen.getByTestId('claim-take'));
    await waitFor(() => expect(go).toHaveBeenCalledWith('/venue-dashboard'));
    expect(apiRequest).toHaveBeenCalledWith('POST', '/api/claim/tok', { acceptTerms: true });
    expect(refreshUser).toHaveBeenCalled();
  });

  it('asks a visitor to log in, and says when a link is used up', async () => {
    signedIn = false;
    const { unmount } = show(<ClaimPage />);
    expect(await screen.findByTestId('claim-login')).toBeTruthy();
    expect(screen.queryByTestId('claim-take')).toBeNull();
    unmount();
    answers['/api/claim/tok'] = { ...(answers['/api/claim/tok'] as object), status: 'taken' };
    show(<ClaimPage />);
    expect((await screen.findByTestId('claim-taken')).textContent).toContain('already has an owner');
  });
});

describe('the menu', () => {
  it('has Set up partners for a growth manager only, whatever their role', () => {
    const keys = (growthCities: string[] | null) => buildProfileMenu({ role: 'participant', growthCities }).role.map((item) => item.key);
    expect(keys(['Amsterdam'])).toEqual(['growth']);
    expect(keys(null)).toEqual([]);
  });
});
