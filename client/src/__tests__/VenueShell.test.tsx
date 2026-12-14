import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// Tim, 29 Nov: the venue dashboard gets the organiser's left menu, with the
// design's items, and every old ?tab= link still opens the right section.
// Point 91 (board D3): Deals is the one Deals page, next to Collab board, and
// the old Offers and Active Deals links open it.

let currentSearch = '';
let currentPath = '/venue-dashboard';
vi.mock('wouter', () => ({
  useLocation: () => [currentPath, vi.fn()],
  useSearch: () => currentSearch,
  Link: ({ children, href, ...rest }: any) => <a href={href} {...rest}>{children}</a>,
}));
vi.mock('@/components/navigation', () => ({ default: () => <nav /> }));
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ user: { firstName: 'Ana' }, isAuthenticated: true, isLoading: false }),
}));

import { VenueShell, VENUE_MENU, resolveVenueTab, countVenueOffersWaiting } from '@/components/dashboard/VenueShell';

function renderShell(deals: any, phoneMenu = true) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: async () => deals } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <VenueShell phoneMenu={phoneMenu}><p>content</p></VenueShell>
    </QueryClientProvider>,
  );
}

describe('venue menu', () => {
  it('has the items of board D3, in order, with Deals next to Match', () => {
    expect(VENUE_MENU.map((item) => item.label)).toEqual([
      'Overview', 'My venues', 'Schedule', 'Sales', 'Money', 'Deals', 'Match', 'Promote', 'Analytics',
    ]);
    expect(VENUE_MENU.find((item) => item.label === 'Deals')!.href).toBe('/deals');
  });

  it('opens the right section for old and new ?tab= links', () => {
    expect(resolveVenueTab('')).toBe('overview');
    expect(resolveVenueTab('tab=payouts')).toBe('money');
    expect(resolveVenueTab('tab=payouts&stripe_success=true')).toBe('money');
    expect(resolveVenueTab('tab=bookings')).toBe('sales');
    expect(resolveVenueTab('tab=sales')).toBe('sales');
    // Offers and Active Deals are phases on the Deals page now.
    expect(resolveVenueTab('tab=partners')).toBe('deals');
    expect(resolveVenueTab('tab=deals')).toBe('deals');
    expect(resolveVenueTab('tab=offers')).toBe('deals');
    expect(resolveVenueTab('tab=active-deals')).toBe('deals');
    // Postings, open events and flash deals stay, under Match.
    expect(resolveVenueTab('tab=deals&sub=flash-deals')).toBe('flash-deals');
    expect(resolveVenueTab('tab=open-events')).toBe('open-events');
    expect(resolveVenueTab('tab=my-postings')).toBe('my-postings');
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

  it('marks Deals on the Deals page and shows the deals that need you', async () => {
    currentPath = '/deals';
    currentSearch = '';
    renderShell({ threads: [], needsYou: 2 });
    const menu = screen.getByTestId('venue-menu');
    expect(within(menu).getByTestId('venue-menu-deals').getAttribute('aria-current')).toBe('page');
    expect(within(menu).getByTestId('venue-menu-overview').getAttribute('aria-current')).toBeNull();
    expect((await within(menu).findByTestId('venue-menu-deals-count')).textContent).toBe('2');
    expect(screen.getByText('content')).toBeTruthy();
  });

  it('shows the Match row on open events, and keeps the menu off the phone on Deals', () => {
    currentPath = '/venue-dashboard';
    currentSearch = 'tab=open-events';
    renderShell({ threads: [], needsYou: 0 });
    expect(screen.getByTestId('venue-menu-match').getAttribute('aria-current')).toBe('page');
    expect(screen.getByTestId('venue-menu-sub-open-events').getAttribute('aria-current')).toBe('page');
    expect(screen.getByTestId('venue-menu-sub-flash-deals').getAttribute('aria-current')).toBeNull();
  });

  it('marks Match on the Match page without the old row of chips (Tim, 14 Dec)', () => {
    currentPath = '/match';
    currentSearch = '';
    renderShell({ threads: [], needsYou: 0 });
    expect(screen.getByTestId('venue-menu-match').getAttribute('aria-current')).toBe('page');
    expect(screen.getByTestId('venue-menu-match').getAttribute('href')).toBe('/match');
    expect(screen.queryByTestId('venue-menu-subs')).toBeNull();
  });

  it('hides the menu on a phone when the page asks (the app tab bar leads there)', () => {
    currentPath = '/deals';
    currentSearch = '';
    renderShell({ threads: [], needsYou: 0 }, false);
    expect(screen.getByTestId('venue-menu').className).toContain('hidden');
    expect(screen.getByTestId('venue-menu').className).toContain('lg:block');
  });
});
