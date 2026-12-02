import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// Tim, 2 Dec: participants do not see the Collab board. Organisers, venues,
// brands and communities do, on a phone as on a laptop.

let authState: any;
const navigate = vi.fn();
const toast = vi.fn();
vi.mock('wouter', () => ({
  useLocation: () => ['/collab-opportunities', navigate],
  useSearch: () => '',
  Link: ({ children, href, ...rest }: any) => <a href={href} {...rest}>{children}</a>,
}));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => authState }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('@/components/navigation', () => ({ default: () => <nav /> }));
vi.mock('@/components/PartnerToolingGate', () => ({ default: ({ children }: any) => <>{children}</> }));
vi.mock('@/components/CreateFlow/IdeaFlow', () => ({ default: () => null }));
vi.mock('@/components/PostCollabIdeaModal', () => ({ default: () => null }));
vi.mock('@/components/CollabIdeaDetailDialog', () => ({ default: () => null }));

import CollabOpportunities from '@/pages/collab-opportunities';

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, queryFn: async () => ({ ready: [], forming: [], pastIdeas: [], suggestions: [] }) } },
  });
  return render(<QueryClientProvider client={client}><CollabOpportunities /></QueryClientProvider>);
}

beforeEach(() => {
  navigate.mockReset();
  toast.mockReset();
});

describe('the Collab board', () => {
  it('sends a participant away with a short message', () => {
    authState = { user: { id: 'p1', role: 'participant' }, isAuthenticated: true, isLoading: false };
    renderPage();
    expect(navigate).toHaveBeenCalledWith('/plan', { replace: true });
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'The Collab board is for hosts' }));
    expect(screen.queryByText('Collab Opportunities')).toBeNull();
  });

  it.each(['creator', 'venue_provider', 'promoter'])('opens for a %s', (role) => {
    authState = { user: { id: 'u1', role }, isAuthenticated: true, isLoading: false };
    renderPage();
    expect(navigate).not.toHaveBeenCalled();
    expect(screen.getByText('Collab Opportunities')).toBeTruthy();
  });
});
