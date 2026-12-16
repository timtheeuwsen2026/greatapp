import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// Tim, 14 Dec: "Collab board" is called Match everywhere a user sees it.

vi.mock('wouter', () => ({
  Link: ({ children, href, ...rest }: any) => <a href={href} {...rest}>{children}</a>,
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/lib/queryClient', () => ({ apiRequest: vi.fn() }));

import MyOpenPostings from '../components/MyOpenPostings';

function renderWith(postings: unknown[]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(['/api/collab/ideas/mine'], postings);
  return render(<QueryClientProvider client={client}><MyOpenPostings /></QueryClientProvider>);
}

describe('My open postings say Match', () => {
  it('points an empty list at Match', () => {
    renderWith([]);
    const link = screen.getByRole('link', { name: 'Match' });
    expect(link.getAttribute('href')).toBe('/match');
    expect(document.body.textContent).not.toMatch(/Collab Opportunities/);
  });

  it('says an open posting is visible in Match', () => {
    renderWith([{ id: 'a', title: 'Sea swim', status: 'open', city: 'Barcelona', region: null, period: 'Sundays', groupSize: '10', responseCount: 0 }]);
    expect(screen.getByText('Visible in Match')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Collab Opportunities/);
  });
});
