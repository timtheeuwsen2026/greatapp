import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// La Huella, 10 Dec: book one time of a slot like on ClassPass. A day on the
// calendar, then that day's times with the spots left; a full time can't be
// picked. A free time holds a real spot; a paid slot is still a request.

const apiRequest = vi.fn();
const invalidateQueries = vi.fn();
const navigate = vi.fn();
vi.mock('@/lib/queryClient', () => ({
  apiRequest: (...args: any[]) => apiRequest(...args),
  queryClient: { invalidateQueries: (...args: any[]) => invalidateQueries(...args) },
  readableError: (error: any, fallback = 'Something went wrong') => error?.message || fallback,
}));
vi.mock('wouter', () => ({
  useLocation: () => ['/v/la-huella', navigate],
  Link: ({ children, href, ...rest }: any) => <a href={href} {...rest}>{children}</a>,
}));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'guest' }, isAuthenticated: true, isLoading: false }) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/components/navigation', () => ({ default: () => <nav /> }));

import { SlotBookSheet } from '../components/profiles/SlotBookSheet';

function localDay(offset: number): string {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

const day = localDay(2);
const gym = {
  id: 'gym',
  venueId: 'huella',
  title: 'Hyrox open gym',
  description: 'Train the Hyrox stations',
  weekdays: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'],
  startTime: '17:00',
  endTime: '20:00',
  slotMinutes: 60,
  spots: 3,
  pricePerPerson: null,
  ticketType: 'free',
  currency: 'EUR',
  openTo: ['bookings', 'group'],
  startsOn: localDay(0),
  repeatWeeks: 4,
  status: 'published',
  addons: [{ id: 'coffee', name: 'Coffee', price: 2.5, currency: 'EUR' }],
};

const times = {
  slotId: 'gym',
  days: [{
    day,
    times: [
      { start: '17:00', end: '18:00', spots: 3, booked: 0, left: 3, full: false },
      { start: '18:00', end: '19:00', spots: 3, booked: 3, left: 0, full: true },
      { start: '19:00', end: '20:00', spots: 3, booked: 2, left: 1, full: false },
    ],
  }],
};

function renderSheet(slot: any = gym) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, queryFn: async ({ queryKey }) => (queryKey.join('/') === '/api/venue-open-slots/gym/times' ? times : []) } },
  });
  return render(
    <QueryClientProvider client={client}>
      <SlotBookSheet
        open
        onOpenChange={() => {}}
        venue={{ id: 'huella', name: 'La Huella', createdBy: 'owner' }}
        dates={[{ slot, day }]}
        initialKey={`gym|${day}`}
      />
    </QueryClientProvider>,
  );
}

describe('Book a time on a slot', () => {
  beforeEach(() => {
    apiRequest.mockReset();
    invalidateQueries.mockReset();
  });

  it('shows the times of the day with spots left, and Full ones disabled', async () => {
    renderSheet();
    const full = await screen.findByTestId('slot-time-18:00');
    expect(full.textContent).toContain('Full');
    expect((full as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('slot-time-17:00').textContent).toContain('3 left');
    expect(screen.getByTestId('slot-time-19:00').textContent).toContain('1 left');
    expect(screen.getByTestId('slot-calendar')).toBeTruthy();
  });

  it('holds a spot on a free time and confirms it', async () => {
    apiRequest.mockResolvedValue({
      json: async () => ({ id: 'b1', day, startTime: '19:00', endTime: '20:00', people: 1 }),
    });
    renderSheet();
    fireEvent.click(await screen.findByTestId('slot-time-19:00'));
    fireEvent.click(screen.getByTestId('slot-book-addon-coffee'));
    expect(screen.getByTestId('button-book-slot-time').textContent).toBe('Book 19:00');
    fireEvent.click(screen.getByTestId('button-book-slot-time'));

    await waitFor(() => expect(apiRequest).toHaveBeenCalledTimes(1));
    expect(apiRequest.mock.calls[0].slice(0, 2)).toEqual(['POST', '/api/venue-open-slots/gym/book']);
    expect(apiRequest.mock.calls[0][2]).toMatchObject({ day, startTime: '19:00', people: 1, addonIds: ['coffee'] });
    expect(await screen.findByTestId('slot-booked')).toBeTruthy();
    expect(screen.getByText("It's in your Plan. You can cancel it there.")).toBeTruthy();
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['/api/slot-bookings/mine'] });
  });

  it('keeps more people than are left at a time from booking it', async () => {
    renderSheet();
    fireEvent.click(await screen.findByTestId('slot-time-19:00'));
    expect(screen.getByText('Up to 1 at this time.')).toBeTruthy();
  });

  it('still sends a paid slot as a request in a chat, with the chosen time', async () => {
    apiRequest
      .mockResolvedValueOnce({ json: async () => ({ id: 'room1' }) })
      .mockResolvedValueOnce({ json: async () => ({}) });
    renderSheet({ ...gym, ticketType: 'paid', pricePerPerson: '12.00' });
    fireEvent.click(await screen.findByTestId('slot-time-17:00'));
    expect(screen.queryByTestId('button-book-slot-time')).toBeNull();
    fireEvent.click(screen.getByTestId('button-send-slot-request'));

    await waitFor(() => expect(apiRequest).toHaveBeenCalledTimes(2));
    expect(apiRequest.mock.calls[0].slice(0, 2)).toEqual(['POST', '/api/deal-rooms']);
    expect(apiRequest.mock.calls[1][2].body).toContain('17:00 to 18:00');
    expect(navigate).toHaveBeenCalledWith('/deal-rooms/room1');
  });

  it('offers organisers a chat for the space for their own event', async () => {
    renderSheet();
    expect(await screen.findByTestId('button-slot-own-event')).toBeTruthy();
  });
});
