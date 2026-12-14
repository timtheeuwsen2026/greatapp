import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { weekdayOf } from '@shared/venueOpenSlots';

// Tim, 7 Dec: a venue's Live open slot showed only on the venue page, not in
// the Events list or cards; and cards of events he had booked did not say so.

const navigate = vi.fn();
vi.mock('wouter', () => ({
  useLocation: () => ['/experiences', navigate],
  Link: ({ children, href, ...rest }: any) => <a href={href} {...rest}>{children}</a>,
}));
vi.mock('@/components/navigation', () => ({ default: () => <nav /> }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'u1' }, isAuthenticated: true, isLoading: false }) }));
vi.mock('@/hooks/useCity', () => ({ useCity: () => ({ city: 'Barcelona', setCity: vi.fn() }) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

import Experiences from '../pages/experiences';

function localDay(offset: number): string {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

const tomorrow = localDay(1);

const event = (id: string, title: string, offset: number) => ({
  id,
  slug: `${id}-slug`,
  title,
  city: 'Barcelona',
  location: 'Barcelona',
  status: 'published',
  activity: 'running',
  category: 'move',
  startDate: localDay(offset),
  endDate: localDay(offset),
  startTime: '10:00',
  ticketSkus: [],
  price: '0',
  currentParticipants: 2,
  maxParticipants: 20,
});

const laCasa = {
  id: 'casa',
  venueId: 'la-casa',
  title: 'Lunch table',
  weekdays: [weekdayOf(tomorrow)],
  startTime: '12:00',
  endTime: '13:00',
  spots: 4,
  pricePerPerson: '10.00',
  currency: 'EUR',
  openTo: ['bookings'],
  startsOn: tomorrow,
  repeatWeeks: 4,
  status: 'published',
  venueName: 'La Casa Coffee',
  venueSlug: 'la-casa-coffee',
  venueCity: 'Barcelona',
  venueCover: null,
};

const data: Record<string, unknown> = {
  '/api/experiences?includeParticipants=true': [event('e1', 'Sunday 5K', 3), event('e2', 'Track night', 4)],
  '/api/ideas/open?city=Barcelona': [],
  '/api/venue-open-slots': [
    laCasa,
    { ...laCasa, id: 'ams', venueName: 'Amsterdam Cafe', venueSlug: 'ams-cafe', venueCity: 'Amsterdam' },
    { ...laCasa, id: 'draft', status: 'draft' },
  ],
  '/api/bookings/my-bookings': [{ id: 'b1', experienceId: 'e1', status: 'confirmed', cancelledAt: null }],
};

function renderEvents() {
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        queryFn: async ({ queryKey }) => data[String(queryKey[0])] ?? [],
      },
    },
  });
  return render(<QueryClientProvider client={client}><Experiences /></QueryClientProvider>);
}

describe('Events: open slots and Going', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/experiences');
    navigate.mockReset();
  });

  it('lists each coming day of a Live slot in the city with Book, and Going on a booked event', async () => {
    renderEvents();

    const row = await screen.findByTestId(`slot-row-casa-${tomorrow}`);
    expect(row.textContent).toContain('La Casa Coffee');
    expect(row.textContent).toContain('12:00 to 13:00');
    expect(row.textContent).toContain('4 left');
    // Free, Paid or Pay what you want, as on the Swipe cards (Tim, 14 Dec), not the amount.
    expect(within(row).getByTestId(`slot-book-casa-${tomorrow}`).textContent).toBe('Paid · Book');
    expect(within(row).getByTestId(`slot-book-casa-${tomorrow}`).getAttribute('href'))
      .toBe(`/v/la-casa-coffee?slot=casa&date=${tomorrow}`);
    // Weekly for 4 weeks: four days, and only this city's published slots.
    expect(screen.getAllByTestId(/^slot-row-casa-/)).toHaveLength(4);
    expect(screen.queryByTestId(/^slot-row-ams-/)).toBeNull();
    expect(screen.queryByTestId(/^slot-row-draft-/)).toBeNull();

    expect(await screen.findByTestId('event-going-e1')).toBeTruthy();
    expect(screen.queryByTestId('event-going-e2')).toBeNull();
  });

  it('shows slots under All only, as they have no activity', async () => {
    renderEvents();
    await screen.findByTestId(`slot-row-casa-${tomorrow}`);

    fireEvent.click(screen.getByTestId('events-group-move'));
    expect(screen.queryByTestId(/^slot-row-/)).toBeNull();
    expect(screen.getByTestId('event-row-e1')).toBeTruthy();
  });

  it('says Free, Paid or Pay what you want on each event, never the amount (Tim, 14 Dec)', async () => {
    data['/api/experiences?includeParticipants=true'] = [
      event('e1', 'Sunday 5K', 3),
      { ...event('e2', 'Track night', 4), ticketSkus: [{ id: 'std', pricingMode: 'fixed', pricePerPerson: 18 }], price: '18' },
      { ...event('e3', 'Jam session', 5), ticketSkus: [{ id: 'pw', pricingMode: 'pwyw', pricePerPerson: 0 }] },
    ];
    try {
      renderEvents();
      expect((await screen.findByTestId('event-ticket-type-e1')).textContent).toBe('Free');
      expect(screen.getByTestId('event-ticket-type-e2').textContent).toBe('Paid');
      expect(screen.getByTestId('event-ticket-type-e3').textContent).toBe('Pay what you want');
      expect(screen.getByTestId('events-list').textContent).not.toContain('€');
    } finally {
      data['/api/experiences?includeParticipants=true'] = [event('e1', 'Sunday 5K', 3), event('e2', 'Track night', 4)];
    }
  });

  it('is a list only: the cards are on Swipe now (Tim, 11 Dec)', async () => {
    renderEvents();
    await screen.findByTestId(`slot-row-casa-${tomorrow}`);
    expect(screen.queryByTestId('events-view-cards')).toBeNull();
    expect(screen.queryByTestId('event-deck')).toBeNull();
  });
});
