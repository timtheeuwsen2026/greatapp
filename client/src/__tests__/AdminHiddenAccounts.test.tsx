import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// Tim, 21 Dec: PRTNBAR and the Ubud venues were nowhere in Admin.

const setCity = vi.fn();
let param: string | null = 'Barcelona';
const toast = vi.fn();
const apiRequest = vi.fn();
vi.mock('@/hooks/useAdminCity', () => ({ useAdminCity: () => ({ city: param ?? 'all', param, setCity, query: {}, withCity: (url: string) => url }) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('@/lib/queryClient', () => ({ apiRequest: (...args: unknown[]) => apiRequest(...args), readableError: (error: any) => error?.message ?? 'Error' }));

import { AdminCityHiddenNote } from '../components/AdminCityHiddenNote';
import { AdminUnfinishedSignups } from '../components/AdminUnfinishedSignups';

beforeEach(() => {
  param = 'Barcelona';
  setCity.mockReset();
  toast.mockReset();
  apiRequest.mockReset();
});

describe('what the city switch hides', () => {
  it('says how many, and shows them in one tap', () => {
    render(<AdminCityHiddenNote hidden={2} one="venue" many="venues" />);
    expect(screen.getByTestId('admin-city-hidden').textContent).toContain('2 more venues outside Barcelona');
    fireEvent.click(screen.getByTestId('admin-show-all-cities'));
    expect(setCity).toHaveBeenCalledWith('all');
  });

  it('says nothing when nothing is hidden, or every city is shown', () => {
    const { rerender, container } = render(<AdminCityHiddenNote hidden={0} one="venue" many="venues" />);
    expect(container.textContent).toBe('');
    param = null;
    rerender(<AdminCityHiddenNote hidden={3} one="venue" many="venues" />);
    expect(container.textContent).toBe('');
  });
});

describe('unfinished sign-ups', () => {
  const people = Array.from({ length: 7 }, (_, index) => ({
    id: `p${index}`, email: `p${index}@x.test`, firstName: index ? null : 'Alex', role: index ? 'venue_provider' : 'promoter',
    createdAt: '2026-12-18T10:00:00Z', emailConfirmed: false,
  }));
  const renderList = (items: unknown[]) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: async () => ({ available: true, items }) } } });
    return render(<QueryClientProvider client={client}><AdminUnfinishedSignups search="" /></QueryClientProvider>);
  };

  it('lists who never finished, with a button that sends a new link', async () => {
    apiRequest.mockResolvedValue({ json: async () => ({ message: 'A new link is on its way to p0@x.test' }) });
    renderList(people);
    const first = await screen.findByTestId('unfinished-signup-p0');
    expect(first.textContent).toContain('Alex · p0@x.test');
    expect(first.textContent).toContain('Promoter · 18 Dec 2026 · Email not confirmed');
    expect(screen.queryByTestId('unfinished-signup-p6')).toBeNull();
    fireEvent.click(screen.getByText('Show all 7'));
    expect(screen.getByTestId('unfinished-signup-p6')).toBeTruthy();
    fireEvent.click(screen.getByTestId('unfinished-signup-resend-p0'));
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('POST', '/api/admin/unfinished-signups/resend', { email: 'p0@x.test' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Link sent' })));
  });

  it('stays away when there is nobody', async () => {
    const { container } = renderList([]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(container.textContent).toBe('');
  });
});
