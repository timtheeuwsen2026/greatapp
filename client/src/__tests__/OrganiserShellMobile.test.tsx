import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// Tim, 2 Dec: on a phone the organiser dashboard seemed to have only Orders,
// Promote and Settings. The menu was one row scrolling sideways, with most of
// it past the edge. Every item is now on screen at once, wrapped into rows.

vi.mock('wouter', () => ({
  useLocation: () => ['/creator-dashboard', vi.fn()],
  useSearch: () => '',
  Link: ({ children, href, ...rest }: any) => <a href={href} {...rest}>{children}</a>,
}));
vi.mock('@/components/navigation', () => ({ default: () => <nav /> }));
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ user: { firstName: 'Tim' }, isAuthenticated: true, isLoading: false }),
}));

import { OrganiserShell, ORGANISER_MENU } from '@/components/dashboard/OrganiserShell';
import { VenueShell, VENUE_MENU } from '@/components/dashboard/VenueShell';

function renderWith(node: React.ReactNode) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: async () => [] } } });
  return render(<QueryClientProvider client={queryClient}>{node}</QueryClientProvider>);
}

describe('dashboard menus on a phone', () => {
  it('lists every organiser item, wrapped rather than scrolled sideways', () => {
    renderWith(<OrganiserShell><p>content</p></OrganiserShell>);
    const menu = screen.getByTestId('organiser-menu');
    for (const item of ORGANISER_MENU) {
      expect(within(menu).getByText(item.label)).toBeTruthy();
    }
    expect(ORGANISER_MENU.map((item) => item.label)).toEqual([
      'Overview', 'My events', 'Orders', 'Money', 'Deals', 'Collab board', 'Promote', 'Community', 'Analytics', 'Settings',
    ]);
    const list = menu.querySelector('ul')!;
    expect(list.className).toContain('grid');
    expect(list.className).not.toContain('overflow-x-auto');
  });

  it('does the same for the venue menu', () => {
    renderWith(<VenueShell><p>content</p></VenueShell>);
    const menu = screen.getByTestId('venue-menu');
    for (const item of VENUE_MENU) {
      expect(within(menu).getByText(item.label)).toBeTruthy();
    }
    expect(menu.querySelector('ul')!.className).not.toContain('overflow-x-auto');
  });
});
