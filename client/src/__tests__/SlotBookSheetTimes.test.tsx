import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// La Huella, 10 Dec: book one time of a slot like on ClassPass. A day on the
// calendar, then that day's times with the spots left; a full time can't be
// picked. A free time holds a real spot. A paid time is paid online through
// its event's checkout (Tim, 11 Dec); only a price in words is a request.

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

function renderSheet(slot: any = gym, options: { asOrganiser?: boolean; answer?: any } = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, queryFn: async ({ queryKey }) => (queryKey.join('/') === '/api/venue-open-slots/gym/times' ? options.answer ?? times : []) } },
  });
  return render(
    <QueryClientProvider client={client}>
      <SlotBookSheet
        open
        onOpenChange={() => {}}
        venue={{ id: 'huella', name: 'La Huella', createdBy: 'owner' }}
        dates={[{ slot, day }]}
        initialKey={`gym|${day}`}
        asOrganiser={options.asOrganiser}
      />
    </QueryClientProvider>,
  );
}

describe('Book a time on a slot', () => {
  beforeEach(() => {
    apiRequest.mockReset();
    invalidateQueries.mockReset();
  });

  it('shows the times of the day with spots left, and sold out ones disabled (point 122.3)', async () => {
    renderSheet();
    const full = await screen.findByTestId('slot-time-18:00');
    expect(full.textContent).toContain('Sold out');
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

  it('books a paid time online: Pay opens the checkout of that time', async () => {
    const assign = vi.fn();
    const original = window.location;
    Object.defineProperty(window, 'location', { configurable: true, value: { ...original, assign } });
    try {
      apiRequest.mockResolvedValueOnce({ json: async () => ({ checkoutUrl: '/checkout/exp-1?ticketSkuId=slot&quantity=1' }) });
      renderSheet({ ...gym, ticketType: 'paid', pricePerPerson: '12.00', priceUnit: 'person' });
      fireEvent.click(await screen.findByTestId('slot-time-17:00'));
      expect(screen.queryByTestId('button-send-slot-request')).toBeNull();
      expect(screen.getByTestId('button-pay-slot-time').textContent).toBe('Pay €12 to book');
      fireEvent.click(screen.getByTestId('button-pay-slot-time'));
      await waitFor(() => expect(assign).toHaveBeenCalledWith('/checkout/exp-1?ticketSkuId=slot&quantity=1'));
      expect(apiRequest.mock.calls[0].slice(0, 2)).toEqual(['POST', '/api/venue-open-slots/gym/checkout']);
      expect(apiRequest.mock.calls[0][2]).toMatchObject({ day, startTime: '17:00', people: 1 });
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: original });
    }
  });

  it('with a minimum: says how many are in, that the card is only held, and waits for times not open yet', async () => {
    const withMinimum = {
      slotId: 'gym',
      days: [{
        day,
        times: [
          { start: '17:00', end: '18:00', spots: 3, booked: 2, left: 1, full: false, minimum: 4, inSoFar: 2, deadline: '2030-01-01T14:00:00Z', opensAt: null, closed: false },
          { start: '18:00', end: '19:00', spots: 3, booked: 0, left: 3, full: false, minimum: 4, inSoFar: 0, deadline: null, opensAt: '2030-01-01T08:00:00Z', closed: false },
          { start: '19:00', end: '20:00', spots: 3, booked: 0, left: 3, full: false, minimum: 4, inSoFar: 0, deadline: null, opensAt: null, closed: true },
        ],
      }],
    };
    renderSheet({ ...gym, ticketType: 'paid', pricePerPerson: '10', priceUnit: 'hour', minPeople: 4 }, { answer: withMinimum });
    fireEvent.click(await screen.findByTestId('slot-time-17:00'));
    expect(screen.getByTestId('slot-minimum-line').textContent).toBe('Needs 4 people to go ahead · 2 in so far.');
    expect(screen.getByTestId('button-pay-slot-time').textContent).toBe('Reserve 17:00');
    expect(screen.getByTestId('slot-how-it-works').textContent).toMatch(/^Your card is held, not charged\. You pay once 4 people are in/);
    expect((screen.getByTestId('slot-time-18:00') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('slot-time-18:00').textContent).toContain('Opens');
    expect((screen.getByTestId('slot-time-19:00') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('slot-time-19:00').textContent).toContain('Off');
  });

  it('still sends a request in a chat when the price is said in words, with the chosen time', async () => {
    apiRequest
      .mockResolvedValueOnce({ json: async () => ({ id: 'room1' }) })
      .mockResolvedValueOnce({ json: async () => ({}) });
    renderSheet({ ...gym, ticketType: 'paid', pricePerPerson: null, priceUnit: 'different', priceNote: 'A share of the door' });
    fireEvent.click(await screen.findByTestId('slot-time-17:00'));
    expect(screen.queryByTestId('button-book-slot-time')).toBeNull();
    fireEvent.click(screen.getByTestId('button-send-slot-request'));

    await waitFor(() => expect(apiRequest).toHaveBeenCalledTimes(2));
    expect(apiRequest.mock.calls[0].slice(0, 2)).toEqual(['POST', '/api/deal-rooms']);
    expect(apiRequest.mock.calls[1][2].body).toContain('17:00 to 18:00');
    expect(navigate).toHaveBeenCalledWith('/deal-rooms/room1');
  });

  it('offers organisers a chat for the space for their own event, only as organiser', async () => {
    renderSheet(gym, { asOrganiser: true });
    expect(await screen.findByTestId('button-slot-own-event')).toBeTruthy();
  });

  it('shows a participant no collab link', async () => {
    renderSheet();
    await screen.findByTestId('slot-time-17:00');
    expect(screen.queryByTestId('button-slot-own-event')).toBeNull();
  });
});
