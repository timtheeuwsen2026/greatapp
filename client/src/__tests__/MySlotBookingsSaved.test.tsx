import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// Tim, 11 Dec: slot times saved from Swipe or a venue page are listed in Plan
// under Saved, with Book (the venue page opens on that slot and day) and Remove.

const apiRequest = vi.fn();
const invalidateQueries = vi.fn();
vi.mock('@/lib/queryClient', () => ({
  apiRequest: (...args: any[]) => apiRequest(...args),
  queryClient: { invalidateQueries: (...args: any[]) => invalidateQueries(...args) },
  readableError: (error: any) => error?.message || 'Something went wrong',
}));
vi.mock('wouter', () => ({ Link: ({ children, href, ...rest }: any) => <a href={href} {...rest}>{children}</a> }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

import { MySlotBookings } from '../components/events/MySlotBookings';

const slot = {
  id: 'gym', venueId: 'huella', title: 'Open gym', weekdays: ['mon'], startTime: '10:00', endTime: '12:00', slotMinutes: 60,
  spots: 5, pricePerPerson: '10', priceUnit: 'hour', ticketType: 'paid', currency: 'EUR', openTo: ['bookings'],
  startsOn: '2030-01-07', repeatWeeks: 4, status: 'published', minPeople: 3, minScope: 'time',
  venueName: 'La Huella', venueSlug: 'la-huella', booked: { '2030-01-07|11:00': 2 }, open: true,
};

function renderPlan(saved: any[]) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, queryFn: async ({ queryKey }) => (queryKey[0] === '/api/saved-slots' ? saved : []) } },
  });
  return render(<QueryClientProvider client={client}><MySlotBookings /></QueryClientProvider>);
}

describe('Saved slots in Plan', () => {
  beforeEach(() => { apiRequest.mockReset(); invalidateQueries.mockReset(); });

  it('lists a saved time with the spots, the minimum, Book and Remove', async () => {
    apiRequest.mockResolvedValue({ json: async () => ({ removed: true }) });
    renderPlan([{ id: 's1', slotId: 'gym', day: '2030-01-07', start: '11:00', slot }]);
    const row = await screen.findByTestId('plan-saved-slot-s1');
    expect(row.textContent).toContain('Open gym');
    expect(row.textContent).toContain('3 left · 2 of 3 needed');
    expect(screen.getByTestId('plan-saved-book-s1').getAttribute('href')).toBe('/v/la-huella?slot=gym&date=2030-01-07');
    fireEvent.click(screen.getByTestId('plan-saved-remove-s1'));
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('DELETE', '/api/saved-slots/s1'));
    await waitFor(() => expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['/api/saved-slots'] }));
  });

  it('says when a saved slot can no longer be booked, without Book', async () => {
    renderPlan([{ id: 's2', slotId: 'gym', day: '2030-01-07', start: null, slot: { ...slot, open: false } }]);
    const row = await screen.findByTestId('plan-saved-slot-s2');
    expect(row.textContent).toContain('No longer open');
    expect(screen.queryByTestId('plan-saved-book-s2')).toBeNull();
  });
});
