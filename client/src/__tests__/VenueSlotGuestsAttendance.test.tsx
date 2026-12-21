import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// Point 122.7: a guest of a slot time is checked in from an hour before the
// start and marked no-show only once it has started, not days before.

vi.mock('wouter', () => ({
  useParams: () => ({ slotId: 's1' }),
  useSearch: () => 'day=2026-12-23',
  useLocation: () => ['/venue-dashboard/slots/s1/guests', vi.fn()],
  Link: ({ children, href }: any) => <a href={href}>{children}</a>,
}));
vi.mock('@/components/dashboard/VenueShell', () => ({ VenueShell: ({ children }: any) => <div>{children}</div> }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/lib/queryClient', () => ({ apiRequest: vi.fn(), readableError: (error: any) => error?.message }));

import VenueSlotGuests from '../pages/venue-slot-guests';

const hour = 60 * 60 * 1000;

function renderList(startsIn: number, attendance = 'unknown') {
  const start = Date.now() + startsIn;
  const list = {
    slot: { id: 's1', title: 'QA Yoga Wednesday', startTime: '18:00', endTime: '19:00', spots: 8, refundPolicy: 'flexible', refundHours: 24, houseRules: null },
    venue: { id: 'raro', name: 'Raro Coffee', city: 'Barcelona' },
    day: '2026-12-23',
    dayLabel: 'Wed 23 Dec',
    cancelled: false,
    counts: { booked: 1, checkedIn: 0, noShow: 0 },
    dates: [],
    times: [{
      startTime: '18:00', endTime: '19:00', experienceId: 'exp-1', checkInPath: '/events/exp-1/check-in',
      counts: { booked: 1, checkedIn: 0, noShow: 0 },
      checkInFrom: new Date(start - hour).toISOString(),
      noShowFrom: new Date(start).toISOString(),
      guests: [{ id: 'b1', bookingId: 'b1', name: 'Koper One', email: null, people: 1, ticketName: null, addons: '', amount: 15,
        status: 'booked', statusLabel: 'Booked', attendance, test: false, bookedAt: null }],
    }],
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: async () => list } } });
  return render(<QueryClientProvider client={client}><VenueSlotGuests /></QueryClientProvider>);
}

const disabled = (testId: string) => (screen.getByTestId(testId) as HTMLButtonElement).disabled;

describe('the guest list before a class', () => {
  it('offers neither check-in nor no-show two days before, and says when they open', async () => {
    renderList(48 * hour);
    await screen.findByTestId('guest-row-b1');
    expect(disabled('guest-checked-in-b1')).toBe(true);
    expect(disabled('guest-no-show-b1')).toBe(true);
    expect(screen.getByTestId('guests-not-yet-18:00').textContent).toContain('Check-in opens 1 hour before 18:00');
  });

  it('offers check-in from an hour before, and no-show once it has started', async () => {
    const { unmount } = renderList(30 * 60 * 1000);
    await screen.findByTestId('guest-row-b1');
    expect(disabled('guest-checked-in-b1')).toBe(false);
    expect(disabled('guest-no-show-b1')).toBe(true);
    unmount();
    renderList(-5 * 60 * 1000);
    await screen.findByTestId('guest-row-b1');
    expect(disabled('guest-no-show-b1')).toBe(false);
    expect(screen.queryByTestId('guests-not-yet-18:00')).toBeNull();
  });

  it('lets a mark made earlier be undone', async () => {
    renderList(48 * hour, 'no_show');
    await screen.findByTestId('guest-row-b1');
    expect(disabled('guest-no-show-b1')).toBe(false);
  });
});
