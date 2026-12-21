import { describe, expect, it, vi } from 'vitest';
import { routeFunction } from '../../tests/routeHarness';
import { buildEventOrders, eventOrderTotals } from '@shared/eventOrders';
import { formatEventWhen } from '@shared/eventTime';
import { slotOrdersWithMoney } from '@shared/slotPayout';
import { isSlotEventSlug } from '@shared/venueOpenSlots';

// Tim, point 122.8: per booking the venue sees the great price, Great's fee and
// what it receives, for its own slots. Events keep hiding the fee from venues.

const bookings = [
  { id: 'b1', userId: 'u1', status: 'confirmed', ticketQuantity: 1, amount: '20.00', totalPrice: '20.00', platformFeeAmount: '4.00', createdAt: '2027-01-02T10:00:00Z' },
  { id: 'b2', userId: 'u2', status: 'confirmed', ticketQuantity: 1, amount: '20.00', totalPrice: '20.00', ticketPlatformFeePct: '15.00', attendanceStatus: 'no_show', createdAt: '2027-01-02T11:00:00Z' },
];

function load() {
  const storage = {
    getBookingsByExperience: vi.fn(async () => bookings),
    getUser: vi.fn(async (id: string) => ({ id, firstName: id === 'u1' ? 'Ana' : 'Joan', lastName: 'Ruiz' })),
  };
  return routeFunction('loadEventOrders', { storage, buildEventOrders, eventOrderTotals, formatEventWhen, isSlotEventSlug, slotOrdersWithMoney });
}

const slotEvent = { id: 's1', slug: 'slot-2027-01-07-1800-ab12cd34', title: 'Morning HIIT', startDate: '2027-01-07T12:00:00Z', status: 'approved', maxParticipants: 9 };
const event = { ...slotEvent, id: 'e1', slug: 'sunday-5k', title: 'Sunday 5K' };

describe('the order sheet of a slot time', () => {
  it('gives the venue the money per booking and the total, the fee from checkout or the booking\'s percentage', async () => {
    const sheet = await load()(slotEvent, 'venue');
    expect(sheet.orders.map((row: any) => [row.person, row.money.paid, row.money.fee, row.money.venueAmount])).toEqual([
      ['Ana R.', 20, 4, 16],
      ['Joan R.', 20, 3, 17],
    ]);
    // A no-show is paid out.
    expect(sheet.slotMoney).toEqual({ paid: 40, fee: 7, venueAmount: 33, addons: 0, spots: 2, bookings: 2 });
  });

  it('gives no fee for an event, and nothing new to the organiser', async () => {
    const venueSheet = await load()(event, 'venue');
    expect(venueSheet.slotMoney).toBeUndefined();
    expect(venueSheet.orders[0].money).toBeUndefined();
    const organiserSheet = await load()(slotEvent, 'organiser');
    expect(organiserSheet.slotMoney).toBeUndefined();
    expect(organiserSheet.orders[0].money).toBeUndefined();
  });
});
