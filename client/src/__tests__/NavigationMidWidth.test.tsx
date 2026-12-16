import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import Navigation from '../components/navigation';

// Around 1016px wide the full top bar was about 175px wider than the window
// and the page scrolled sideways. Between lg (the bar appears) and xl it drops
// its wordmark and writes "Create experience" as a plus. The participant tabs
// stay. jsdom has no layout, so this pins the classes that do it; the widths
// were measured in the browser from 768 to 1280.

vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ user: { id: 'u1', firstName: 'Koper', roles: ['participant'] }, isAuthenticated: true, isLoading: false }),
}));
vi.mock('@/lib/supabase', () => ({ supabase: { auth: { signOut: vi.fn() } } }));
vi.mock('@/components/CityMenu', () => ({ CityMenu: () => <div /> }));
vi.mock('@/components/NoticesBell', () => ({ NoticesBell: () => <div /> }));
vi.mock('@/components/BrandLogo', () => ({ default: () => <div /> }));
vi.mock('@/components/AppModeSwitch', () => ({ AppModeSwitch: () => <div /> }));

function renderNav() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><Navigation /></QueryClientProvider>);
}

describe('the top bar between lg and xl', () => {
  it('drops the wordmark there and brings it back from xl', () => {
    renderNav();
    const wordmark = screen.getByText('experiences');
    expect(wordmark).toHaveClass('lg:hidden', 'xl:inline');
  });

  it('shows the Create experience button as a plus there, with its name kept for screen readers', () => {
    renderNav();
    const button = screen.getByTestId('nav-create-experience');
    expect(button).toHaveAttribute('aria-label', 'Create experience');
    expect(screen.getAllByText('Create experience').find((el) => button.contains(el))).toHaveClass('hidden', 'xl:inline');
  });

  it('keeps every participant tab visible in the bar', () => {
    renderNav();
    for (const id of ['swipe', 'events', 'plan', 'groups', 'rewards']) {
      const tab = screen.getByTestId(`nav-tab-${id}`);
      expect(tab).toBeInTheDocument();
      expect(tab.className).not.toMatch(/\bhidden\b/);
    }
  });
});
