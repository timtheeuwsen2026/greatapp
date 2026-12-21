import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { localToday, weekdayOf } from '@shared/venueOpenSlots';
import { DEFAULT_SLOT_FEE_SETTINGS } from '@shared/slotFees';
import type { VenueEventSales } from '@shared/venueSales';

// Tim, point 122.8: "For every slot and every booking the venue dashboard
// shows: great price, fee, amount the venue receives." The Schedule's
// estimate was a hard-coded 15%; per booking the venue saw no price, fee or net.

vi.mock('wouter', () => ({
  useLocation: () => ['/venue-dashboard', vi.fn()],
  useParams: () => ({ experienceId: 'slot-event' }),
}));
vi.mock('@/lib/queryClient', () => ({
  apiRequest: vi.fn(),
  readableError: (error: any, fallback = 'Something went wrong') => error?.message || fallback,
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/components/VenueIcalSync', () => ({ VenueIcalSync: () => null }));
vi.mock('@/components/VenueUsualTerms', () => ({ VenueUsualTerms: () => null }));
vi.mock('@/components/SharedPhotoUpload', () => ({
  SharedPhotoUpload: ({ children }: any) => <div>{children}</div>,
  PhotoPreview: () => null,
}));
vi.mock('@/components/dashboard/VenueShell', () => ({ VenueShell: ({ children }: any) => <div>{children}</div> }));

import { VenueSchedule } from '../components/VenueSchedule';
import VenueSales from '../components/VenueSales';
import VenueOrderSheet from '../pages/venue-order-sheet';

const today = localToday();

const hiit = (overrides: Record<string, unknown> = {}) => ({
  id: 'hiit',
  venueId: 'v1',
  title: 'Morning HIIT',
  weekdays: [weekdayOf(today)],
  startTime: '18:00',
  endTime: '19:00',
  spots: 9,
  pricePerPerson: '20.00',
  currency: 'EUR',
  openTo: ['bookings'],
  startsOn: today,
  repeatWeeks: 12,
  status: 'published',
  kind: 'slot',
  priceUnit: 'person',
  ticketType: 'paid',
  confirmedAt: new Date().toISOString(),
  booked: {},
  ...overrides,
});

function renderWith(data: Record<string, unknown>, ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, queryFn: async ({ queryKey }) => data[String(queryKey[0])] ?? [] } },
  });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

function renderSchedule(slot: Record<string, unknown>, settings: unknown) {
  return renderWith(
    { '/api/venue-open-slots/mine': [slot], '/api/venue/sales': [], '/api/venues/v1/slot-fee': { settings } },
    <VenueSchedule venues={[{ id: 'v1', name: 'Reboot Bruc', approved: true, coverImageUrl: null }]} />,
  );
}

describe("the Schedule says the venue's own fee per slot (122.8)", () => {
  it('€20 on the platform bands: €4 fee, €16 to the venue', async () => {
    renderSchedule(hiit(), DEFAULT_SLOT_FEE_SETTINGS);
    expect((await screen.findByTestId('slot-payout-line')).textContent)
      .toBe('Great price €20 · Great\'s fee €4 · You receive €16 per person · paid out 1 day after the session');
  });

  it('a venue at 20% in admin: €4 and €16', async () => {
    renderSchedule(hiit(), { ...DEFAULT_SLOT_FEE_SETTINGS, type: 'percent', percent: 20 });
    expect((await screen.findByTestId('slot-payout-line')).textContent).toContain('Great\'s fee €4 · You receive €16 per person');
  });

  it('€35 on the bands: €6 and €29', async () => {
    renderSchedule(hiit({ pricePerPerson: '35.00' }), DEFAULT_SLOT_FEE_SETTINGS);
    expect((await screen.findByTestId('slot-payout-line')).textContent).toContain('Great price €35 · Great\'s fee €6 · You receive €29 per person');
  });
});

describe('Sales: the money of each slot time (122.8)', () => {
  const sales = (overrides: Partial<VenueEventSales> = {}): VenueEventSales => ({
    experienceId: 'slot-event', slugOrId: 'slot-2027-01-07-1800-ab12cd34', title: 'Morning HIIT', venueName: 'Reboot Bruc',
    startDate: '2027-01-07T17:00:00Z', timing: 'upcoming', when: 'Thu 7 Jan 2027, 18:00 – 19:00', currency: 'eur', capacity: 9,
    booked: 2, reserved: 0, expected: 2, checkedIn: 0, addons: [], addonEarned: 0, ...overrides,
  });

  it('shows the great price, the fee and what the venue receives for a slot time', async () => {
    renderWith({ '/api/venue/sales': [sales({ slotMoney: { paid: 40, fee: 8, venueAmount: 32, addons: 0, spots: 2, bookings: 2 } })] }, <VenueSales />);
    const money = await screen.findByTestId('venue-sales-slot-money-slot-event');
    expect(money.textContent).toContain('You receive €32.00 · 2 spots paid');
    expect(money.textContent).toContain('Great price €40 · Great\'s fee €8 · You receive €32');
  });

  it('shows no fee on an event', async () => {
    renderWith({ '/api/venue/sales': [sales({ slugOrId: 'sunday-5k', slotMoney: null })] }, <VenueSales />);
    await screen.findByTestId('venue-sales-slot-event');
    expect(screen.queryByTestId('venue-sales-slot-money-slot-event')).toBeNull();
    expect(screen.getByTestId('venue-sales').textContent).not.toContain('fee');
  });
});

describe('the order sheet of a slot time: money per booking (122.8)', () => {
  const row = (id: string, person: string, money: Record<string, unknown> | null, overrides: Record<string, unknown> = {}) => ({
    bookingId: id, person, email: null, ticketName: '18:00 to 19:00', tickets: 1, addons: [], amount: 20, status: 'paid',
    checkedIn: false, handedOutAt: null, bookedAt: '2027-01-02T10:00:00Z', money, ...overrides,
  });
  const sheet = (orders: unknown[], slotMoney: unknown) => ({
    event: { id: 'slot-event', slug: 'slot-2027-01-07-1800-ab12cd34', title: 'Morning HIIT', when: 'Thu 7 Jan 2027', venue: 'Reboot Bruc', location: null, capacity: 9, status: 'approved' },
    orders,
    totals: { orders: orders.length, tickets: orders.length, amount: 40, addons: [] },
    ...(slotMoney ? { slotMoney } : {}),
  });

  it('shows the great price, the fee and what the venue receives per booking and in total', async () => {
    renderWith({
      '/api/venue/events/slot-event/orders': sheet([
        // The fee written at checkout.
        row('b1', 'Ana R.', { paid: 20, fee: 4, venueAmount: 16, addons: 0, spots: 1, counts: true, feeFrom: 'checkout' }),
        // An older booking: from its ticket fee percentage.
        row('b2', 'Joan P.', { paid: 20, fee: 3, venueAmount: 17, addons: 0, spots: 1, counts: true, feeFrom: 'percent' }),
        // Cancelled without a refund: still the venue's.
        row('b3', 'Marta S.', { paid: 20, fee: 4, venueAmount: 16, addons: 0, spots: 1, counts: true, feeFrom: 'checkout' }, { status: 'cancelled' }),
        row('b4', 'Test B.', { paid: 20, fee: 4, venueAmount: 16, addons: 0, spots: 1, counts: false, feeFrom: 'checkout' }, { test: true }),
        // Disputed with the bank: held out of the payout, and the venue is told why.
        row('b5', 'Pau M.', { paid: 20, fee: 4, venueAmount: 16, addons: 0, spots: 1, counts: false, feeFrom: 'checkout' }, { disputed: true }),
      ], { paid: 60, fee: 11, venueAmount: 49, addons: 0, spots: 3, bookings: 3 }),
    }, <VenueOrderSheet />);
    const b1 = within(await screen.findByTestId('order-row-b1'));
    expect(b1.getByTestId('order-paid-b1').textContent).toBe('€20.00');
    expect(b1.getByTestId('order-fee-b1').textContent).toBe('€4.00');
    expect(b1.getByTestId('order-receive-b1').textContent).toBe('€16.00');
    expect(screen.getByTestId('order-fee-b2').textContent).toBe('€3.00');
    expect(screen.getByTestId('order-receive-b2').textContent).toBe('€17.00');
    expect(screen.getByTestId('order-row-b3').className).not.toContain('line-through');
    expect(screen.getByTestId('order-paid-b3').textContent).toContain('Cancelled without refund: still paid to you');
    expect(screen.getByTestId('order-paid-b4').textContent).toContain('Test booking, not paid out');
    expect(screen.getByTestId('order-paid-b5').textContent).toContain('Disputed with the bank, not paid out');
    expect(screen.getByTestId('order-status-b5').textContent).toBe('Disputed');
    expect(screen.getByTestId('order-status-b1').textContent).toBe('Paid');
    expect(screen.getByTestId('order-sheet-money-receive').textContent).toBe('€49.00');
    expect(screen.getByTestId('order-sheet-money-line').textContent).toBe('Great price €60 · Great\'s fee €11 · You receive €49');
  });

  it('keeps the plain Paid column, and no fee, for an event', async () => {
    renderWith({ '/api/venue/events/slot-event/orders': sheet([row('b1', 'Ana R.', null)], null) }, <VenueOrderSheet />);
    await screen.findByTestId('order-row-b1');
    expect(screen.queryByTestId('order-fee-b1')).toBeNull();
    expect(screen.queryByTestId('order-sheet-money')).toBeNull();
    expect(screen.getByTestId('venue-order-sheet').textContent).not.toContain('Great\'s fee');
  });
});
