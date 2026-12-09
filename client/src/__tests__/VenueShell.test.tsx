import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// Tim, 29 Nov: the venue dashboard gets the organiser's left menu, with the
// design's eight items, and every old ?tab= link still opens the right section.

let currentSearch = '';
vi.mock('wouter', () => ({
  useLocation: () => ['/venue-dashboard', vi.fn()],
  useSearch: () => currentSearch,
  Link: ({ children, href, ...rest }: any) => <a href={href} {...rest}>{children}</a>,
}));
vi.mock('@/components/navigation', () => ({ default: () => <nav /> }));
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ user: { firstName: 'Ana' }, isAuthenticated: true, isLoading: false }),
}));

import { VenueShell, VENUE_MENU, resolveVenueTab, countVenueOffersWaiting } from '@/components/dashboard/VenueShell';

function renderShell(pendingOffers: any[]) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: async () => pendingOffers } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <VenueShell><p>content</p></VenueShell>
    </QueryClientProvider>,
  );
}

describe('venue menu', () => {
  it('has the eight items of the design, in order', () => {
    // Schedule (board D7) replaced Availability and sits after My venues.
    expect(VENUE_MENU.map((item) => item.label)).toEqual([
      'Overview', 'My venues', 'Schedule', 'Sales', 'Money', 'Deals', 'Promote', 'Analytics',
    ]);
  });

  it('opens the right section for old and new ?tab= links', () => {
    expect(resolveVenueTab('')).toBe('overview');
    expect(resolveVenueTab('tab=payouts')).toBe('money');
    expect(resolveVenueTab('tab=payouts&stripe_success=true')).toBe('money');
    expect(resolveVenueTab('tab=bookings')).toBe('sales');
    expect(resolveVenueTab('tab=sales')).toBe('sales');
    expect(resolveVenueTab('tab=partners')).toBe('offers');
    expect(resolveVenueTab('tab=deals')).toBe('offers');
    expect(resolveVenueTab('tab=deals&sub=flash-deals')).toBe('flash-deals');
    expect(resolveVenueTab('tab=offers')).toBe('offers');
    expect(resolveVenueTab('tab=active-deals')).toBe('active-deals');
    expect(resolveVenueTab('tab=open-events')).toBe('open-events');
    expect(resolveVenueTab('tab=promote')).toBe('promote');
    expect(resolveVenueTab('tab=schedule')).toBe('schedule');
    expect(resolveVenueTab('tab=availability')).toBe('schedule');
    expect(resolveVenueTab('tab=nonsense')).toBe('overview');
  });

  it('counts only offers that wait for the venue', () => {
    expect(countVenueOffersWaiting([
      { contract: { status: 'pending' } },
      { contract: { status: 'countered' } },
      {},
    ])).toBe(2);
    expect(countVenueOffersWaiting(undefined)).toBe(0);
  });

  it('marks the open section and shows the offers waiting next to Deals', async () => {
    currentSearch = 'tab=active-deals';
    renderShell([{ contract: { status: 'pending' } }]);
    const menu = screen.getByTestId('venue-menu');
    expect(within(menu).getByTestId('venue-menu-deals')).toHaveAttribute('aria-current', 'page');
    expect(within(menu).getByTestId('venue-menu-overview')).not.toHaveAttribute('aria-current');
    expect(await within(menu).findByTestId('venue-menu-deals-count')).toHaveTextContent('1');
    expect(screen.getByText('content')).toBeInTheDocument();
  });
});
