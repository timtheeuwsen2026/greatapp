import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// Tim, 10 Dec 15:20: La Huella's open slot showed in its Schedule but not in
// Events. This is the slot exactly as the public list sends it now. Events
// shows it; the list only had it once the venue was approved (14:34 that day).

vi.mock('wouter', () => ({
  useLocation: () => ['/experiences', vi.fn()],
  Link: ({ children, href, ...rest }: any) => <a href={href} {...rest}>{children}</a>,
}));
vi.mock('@/components/navigation', () => ({ default: () => <nav /> }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: null, isAuthenticated: false, isLoading: false }) }));
vi.mock('@/hooks/useCity', () => ({ useCity: () => ({ city: 'Barcelona', setCity: vi.fn() }) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

import Experiences from '../pages/experiences';

const laHuella = {
  id: 'c51fcab9-d630-4749-9197-144d13cc2416',
  venueId: 'caca1eed-0281-4365-98d9-97bc0a1381fa',
  title: 'Meet & Open Gym Session',
  weekdays: ['mon'],
  startTime: '10:00',
  endTime: '17:00',
  spots: 10,
  pricePerPerson: '10.00',
  currency: 'EUR',
  openTo: ['bookings', 'group'],
  startsOn: '2026-12-14',
  repeatWeeks: 8,
  status: 'published',
  kind: 'slot',
  priceUnit: 'hour',
  priceNote: null,
  confirmedAt: '2026-12-10T09:50:53.424Z',
  updatedAt: '2026-12-10T09:50:53.424Z',
  venueName: 'La Huella Workout Club Gran Via',
  venueSlug: 'la-huella-workout-club-gran-via-barcelona',
  venueCity: 'Barcelona',
  venueCover: null,
  venueLatitude: null,
  venueLongitude: null,
};

const sundaySocial = {
  id: 'e1',
  slug: 'sunday-social',
  title: 'Good Soles X Raro Coffee | Sunday Social',
  city: 'Barcelona',
  location: 'Barcelona',
  status: 'published',
  activity: 'running',
  category: 'move',
  startDate: '2026-12-13T12:00:00.000Z',
  startTime: '09:30',
  ticketSkus: [],
  price: '0',
  currentParticipants: 2,
  maxParticipants: 20,
};

function renderEvents(slots: unknown[]) {
  const data: Record<string, unknown> = {
    '/api/experiences?includeParticipants=true': [sundaySocial],
    '/api/ideas/open?city=Barcelona': [],
    '/api/venue-open-slots': slots,
  };
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, queryFn: async ({ queryKey }) => data[String(queryKey[0])] ?? [] } },
  });
  return render(<QueryClientProvider client={client}><Experiences /></QueryClientProvider>);
}

describe("Events: La Huella's slot (10 Dec)", () => {
  afterEach(() => {
    vi.useRealTimers();
    window.history.replaceState(null, '', '/experiences');
  });

  it('lists the slot on its Mondays and puts it second in the cards, after the Sunday event', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 10, 15, 20));
    renderEvents([laHuella]);

    const row = await screen.findByTestId(`slot-row-${laHuella.id}-2026-12-14`);
    expect(row.textContent).toContain('La Huella Workout Club Gran Via');
    expect(row.textContent).toContain('€10 per hour · Book');
    expect(screen.getAllByTestId(new RegExp(`^slot-row-${laHuella.id}-`))).toHaveLength(4);

    fireEvent.click(screen.getByTestId('events-view-cards'));
    fireEvent.click(await screen.findByTestId('deck-skip'));
    expect((await screen.findByTestId('slot-card')).textContent).toContain('Meet & Open Gym Session');
  });

  it('has nothing to show while the venue is not approved: the public list leaves the slot out', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 10, 12, 0));
    renderEvents([]);

    await screen.findByTestId('event-row-e1');
    expect(screen.queryByTestId(/^slot-row-/)).toBeNull();
  });
});
