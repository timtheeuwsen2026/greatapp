import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// Tim, 14 Dec ("Match first"): Match is a stack of cards. Swipe right (or
// Match) opens the deal room at once; Skip saves the skip; no chips from the
// old Collab Opportunities page.

const navigate = vi.fn();
const toast = vi.fn();
const apiRequest = vi.fn();

vi.mock('wouter', () => ({
  useLocation: () => ['/match', navigate],
  Link: ({ children, href, ...rest }: any) => <a href={href} {...rest}>{children}</a>,
  useSearch: () => '',
  useRoute: () => [false, null],
}));
vi.mock('@/components/navigation', () => ({ default: () => <nav /> }));
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ user: { id: 'tim', role: 'creator', roles: ['participant', 'creator'] }, isAuthenticated: true, isLoading: false }),
}));
let city = 'Barcelona';
vi.mock('@/hooks/useCity', () => ({ useCity: () => ({ city, setCity: vi.fn(), chosen: true, suggested: null }) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('@/lib/queryClient', () => ({
  apiRequest: (...args: unknown[]) => apiRequest(...args),
  readableError: (error: any) => error?.message ?? 'Error',
  queryClient: { invalidateQueries: vi.fn() },
}));
vi.mock('@/components/PartnerToolingGate', () => ({ default: ({ children }: any) => <>{children}</> }));
vi.mock('@/components/dashboard/OrganiserShell', () => ({ OrganiserShell: ({ children }: any) => <div>{children}</div> }));
vi.mock('@/components/dashboard/VenueShell', () => ({ VenueShell: ({ children }: any) => <div>{children}</div> }));
vi.mock('@/components/dashboard/PromoterShell', () => ({ PromoterShell: ({ children }: any) => <div>{children}</div> }));
vi.mock('@/pages/deals', () => ({ dealsShellFor: () => 'organiser' }));
vi.mock('@/pages/create-experience', () => ({ IDEA_FLOW_HREF: '/create-experience?start=idea' }));

import MatchPage from '../pages/match';

const raro = {
  key: 'venue:raro', type: 'venue', id: 'raro', ownerId: 'rosa', title: 'Raro Coffee', kicker: 'Venue · Barcelona',
  about: 'Coffee and a room for groups.', photoUrl: null, city: 'Barcelona',
  terms: ['€25 per hour for the space', 'Free spot after 7 people'], slots: ['Sat 20 Dec · 10:00 to 12:00 · Morning flow'],
  tags: [], progress: null, askMeFirst: true, href: '/v/raro',
};
const brand = { ...raro, key: 'brand:acme', type: 'brand', id: 'acme', ownerId: 'acme', title: 'Acme Drinks', kicker: 'Brand', terms: [], slots: [], askMeFirst: false, href: '/brands/acme' };
const starter = { ...raro, key: 'starter:s1', type: 'starter', id: 's1', ownerId: null, title: 'Run + coffee', about: 'Easy run, then coffee.', terms: [], slots: [], askMeFirst: false, href: null };

let requestedKeys: unknown[] = [];
function renderPage() {
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        queryFn: async ({ queryKey }) => {
          requestedKeys.push(queryKey);
          return { role: 'creator', types: ['venue', 'brand', 'promoter', 'collab_idea'], cards: [raro, brand], starters: [starter] };
        },
      },
    },
  });
  return render(<QueryClientProvider client={client}><MatchPage /></QueryClientProvider>);
}

describe('Match page', () => {
  beforeEach(() => {
    navigate.mockReset();
    toast.mockReset();
    apiRequest.mockReset();
    requestedKeys = [];
    city = 'Barcelona';
    window.localStorage.clear();
  });

  it('shows the stack for the role in use, with a venue card carrying its terms and open slots', async () => {
    renderPage();
    const top = await screen.findByTestId('match-card-venue:raro');
    expect(within(top).getByText('Raro Coffee')).toBeTruthy();
    expect(within(top).getByTestId('match-card-terms').textContent).toContain('€25 per hour for the space');
    expect(within(top).getByTestId('match-card-slots').textContent).toContain('Morning flow');
    expect(requestedKeys).toContainEqual(['/api/match/cards', { role: 'creator', city: 'Barcelona' }]);
    // One light filter, no chips from the old page.
    expect(screen.getByTestId('match-filters').textContent).toBe('AllVenuesBrandsPromotersCollab ideas');
    expect(screen.queryByText('My open postings')).toBeNull();
    expect(screen.queryByText('Flash deals')).toBeNull();
    expect(screen.queryByText(/Open events for your venue/)).toBeNull();
  });

  it('has its own stack per city, and says which one', async () => {
    city = 'Amsterdam';
    renderPage();
    await screen.findByTestId('match-card-venue:raro');
    expect(requestedKeys).toContainEqual(['/api/match/cards', { role: 'creator', city: 'Amsterdam' }]);
    expect(screen.getByTestId('match-city').textContent).toContain('Partners in Amsterdam');
  });

  it('swipe right matches and opens the deal room', async () => {
    apiRequest.mockResolvedValue({ json: async () => ({ roomId: 'room-9', created: true, requested: true }) });
    renderPage();
    await screen.findByTestId('match-card-venue:raro');
    fireEvent.click(screen.getByTestId('match-yes'));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/deals/room-9'));
    expect(apiRequest).toHaveBeenCalledWith('POST', '/api/match', { type: 'venue', id: 'raro', role: 'creator' });
  });

  it('a drag to the right does the same as the button', async () => {
    apiRequest.mockResolvedValue({ json: async () => ({ roomId: 'room-3', created: true, requested: false }) });
    renderPage();
    const top = await screen.findByTestId('match-card-venue:raro');
    fireEvent.pointerDown(top, { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(top, { clientX: 260, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(top, { clientX: 260, clientY: 100, pointerId: 1 });
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/deals/room-3'));
  });

  it('skip stores the skip and shows the next card; a starter idea opens the idea flow', async () => {
    apiRequest.mockResolvedValue({ json: async () => ({}) });
    renderPage();
    await screen.findByTestId('match-card-venue:raro');
    fireEvent.click(screen.getByTestId('match-skip'));
    expect(apiRequest).toHaveBeenCalledWith('POST', '/api/match/skip', { type: 'venue', id: 'raro' });
    await screen.findByTestId('match-card-brand:acme');
    fireEvent.click(screen.getByTestId('match-skip'));
    const top = await screen.findByTestId('match-card-starter:s1');
    expect(within(top).getByTestId('match-yes').textContent).toContain('Use this idea');
    fireEvent.click(within(top).getByTestId('match-yes'));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/create-experience?start=idea&title=Run+%2B+coffee&about=Easy+run%2C+then+coffee.'));
    expect(apiRequest).not.toHaveBeenCalledWith('POST', '/api/match', expect.anything());
  });

  it('a failed match keeps the card and says so', async () => {
    apiRequest.mockRejectedValue(new Error('This one is yours'));
    renderPage();
    await screen.findByTestId('match-card-venue:raro');
    fireEvent.click(screen.getByTestId('match-yes'));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Could not match' })));
    expect(navigate).not.toHaveBeenCalled();
    expect(screen.getByTestId('match-card-venue:raro')).toBeTruthy();
  });

  it('tap opens the detail', async () => {
    renderPage();
    const top = await screen.findByTestId('match-card-venue:raro');
    fireEvent.pointerDown(top, { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(top, { clientX: 101, clientY: 100, pointerId: 1 });
    const detail = await screen.findByTestId('match-detail');
    expect(within(detail).getByText(/approves each collab first/)).toBeTruthy();
  });
});
