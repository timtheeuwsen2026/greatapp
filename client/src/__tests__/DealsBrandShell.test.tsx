import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import DealsPage, { dealsShellFor } from '../pages/deals';
import { BRAND_MENU, PROVIDER_MENU } from '@/components/dashboard/BrandShell';
import { b2bPlanHref } from '@/lib/b2bPlan';
import { resetAppModeCache, storeAppMode } from '@/lib/appMode';

// A brand is a sponsor profile on a participant account. "As brand", Match
// and Deals sat in the organiser's menu (My events, Orders, Money), the Deals
// page offered "Find a venue" and the Plan tab opened the organiser's events,
// which all refuse a brand.

vi.mock('wouter', () => ({
  useLocation: () => ['/deals', vi.fn()],
  useSearch: () => '',
  useRoute: () => [false, null],
  Link: ({ children, href, ...rest }: any) => <a href={href} {...rest}>{children}</a>,
}));
vi.mock('@/components/navigation', () => ({ default: () => <nav /> }));
vi.mock('@/components/PartnerToolingGate', () => ({ default: ({ children }: any) => <>{children}</> }));
const BRAND = { id: 'brand-1', firstName: 'Koper', role: 'participant', roles: ['participant', 'sponsor'] };
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ user: BRAND, isAuthenticated: true, isLoading: false }),
}));

function renderDeals() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, queryFn: async () => ({ threads: [], needsYou: 0 }) } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <DealsPage />
    </QueryClientProvider>,
  );
}

describe('a brand uses the app as a brand, not as an organiser', () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetAppModeCache();
  });

  it('puts Match and Deals in the brand menu', () => {
    expect(dealsShellFor('sponsor', ['participant', 'sponsor'])).toBe('brand');
    expect(dealsShellFor('participant', ['participant', 'sponsor'])).toBe('brand');
    // An organiser that also has a brand profile keeps its own menu as organiser.
    expect(dealsShellFor('creator', ['participant', 'creator', 'sponsor'])).toBe('organiser');
    expect(dealsShellFor('sponsor', ['participant', 'creator', 'sponsor'])).toBe('brand');
  });

  it('puts a service provider in its own menu, never the organiser one', () => {
    expect(dealsShellFor('service_provider', ['participant', 'service_provider'])).toBe('provider');
    expect(dealsShellFor('participant', ['participant', 'service_provider'])).toBe('provider');
    expect(dealsShellFor('creator', ['participant', 'creator', 'service_provider'])).toBe('organiser');
    for (const item of PROVIDER_MENU) {
      expect(item.href).not.toMatch(/creator-dashboard|\/dashboard\//);
    }
    expect(b2bPlanHref(['participant', 'service_provider'], 'service_provider')).toBe('/service-provider-dashboard');
    expect(b2bPlanHref(['participant', 'service_provider'])).toBe('/service-provider-dashboard');
  });

  it('never links a brand to the organiser pages', () => {
    for (const item of BRAND_MENU) {
      expect(item.href).not.toMatch(/creator-dashboard|\/dashboard\//);
    }
    expect(b2bPlanHref(['participant', 'sponsor'], 'sponsor')).toBe('/partner');
    expect(b2bPlanHref(['participant', 'sponsor'])).toBe('/partner');
    expect(b2bPlanHref(['participant', 'creator', 'sponsor'], 'creator')).toBe('/creator-dashboard?tab=experiences');
  });

  it('shows the Deals page in the brand menu with a brand search', async () => {
    storeAppMode('sponsor');
    renderDeals();
    const menu = await screen.findByTestId('brand-menu');
    expect(within(menu).getByText('Brand')).toBeTruthy();
    expect(within(menu).queryByText('My events')).toBeNull();
    expect(within(menu).queryByText('Orders')).toBeNull();
    expect(within(menu).queryByText('Money')).toBeNull();
    expect(screen.queryByTestId('organiser-menu')).toBeNull();
    const find = await screen.findByTestId('deals-find');
    expect(find.textContent).not.toMatch(/venue/i);
    expect(find.getAttribute('href')).toBe('/match');
  });
});
