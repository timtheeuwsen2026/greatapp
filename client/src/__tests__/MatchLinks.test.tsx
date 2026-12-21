import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// Tim, 14 Dec: the Collab board is Match, at /match. The idea page's "Find a
// host or venue" and the brand profile's save still opened the old Collab
// Opportunities page, which stays only for old links.

const navigate = vi.fn();
const apiRequest = vi.fn();

vi.mock('wouter', () => ({
  useLocation: () => ['/', navigate],
  useParams: () => ({ id: 'idea-1' }),
  Link: ({ children, href, ...rest }: any) => <a href={href} {...rest}>{children}</a>,
}));
vi.mock('@/components/navigation', () => ({ default: () => <nav /> }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ user: { id: 'tim', role: 'creator', roles: ['participant', 'creator'] }, isAuthenticated: true, isLoading: false }),
}));
vi.mock('@/lib/queryClient', () => ({
  apiRequest: (...args: unknown[]) => apiRequest(...args),
  queryClient: { invalidateQueries: vi.fn() },
}));
vi.mock('@/components/events/IdeaCard', () => ({
  IdeaCardFace: () => <div />,
  PeopleIn: () => <div />,
  useIdeaJoin: () => ({ join: vi.fn(), leave: vi.fn(), isPending: false }),
}));

import IdeaPage from '../pages/idea-page';
import SponsorProfileSetup from '../pages/sponsor-profile-setup';

function renderWith(node: JSX.Element, data: Record<string, unknown>) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, queryFn: async ({ queryKey }) => data[String(queryKey[0])] ?? null } },
  });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

beforeEach(() => {
  navigate.mockClear();
  apiRequest.mockReset();
});

describe('links to the Collab board go to Match', () => {
  it('the idea page sends "Find a host or venue" to /match', async () => {
    renderWith(<IdeaPage />, {
      '/api/ideas/idea-1': {
        id: 'idea-1', title: 'Sunrise run', mine: true, experienceDraftId: null, dateOptions: [], votes: {}, myPicks: [],
        joinCount: 0, joinedByMe: false, city: 'Barcelona', place: null, people: [],
      },
    });
    const link = await screen.findByText('Find a host or venue');
    expect(link.closest('a')?.getAttribute('href')).toBe('/match');
  });

  it('a saved brand profile opens Match', async () => {
    apiRequest.mockResolvedValue({ json: async () => ({}) });
    renderWith(<SponsorProfileSetup />, {
      '/api/sponsor-profile': {
        displayName: 'Acme Drinks', sponsorCategories: ['move'], targetAudience: 'Runners', offering: 'product', openToContact: true,
      },
    });
    const save = await screen.findByRole('button', { name: /save/i });
    await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(save);
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/match'));
  });
});
