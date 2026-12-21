import { describe, expect, it, vi } from 'vitest';
import { routeFunction, routeResponse } from '../../tests/routeHarness';
import { summariseVenueSales } from '@shared/venueSales';
import { eventPayoutStage } from '@shared/payoutStage';
import { slotBookingMoney, slotMoneyTotals } from '@shared/slotPayout';
import { isSlotEventSlug } from '@shared/venueOpenSlots';

// A venue sees what sold for the events at its own venues, and nobody else's.

describe('the venue sales route', () => {
  function route(venues: any[], extraEvents: any[] = [], extraBookings: any[] = []) {
    const storage = {
      getVenuesByCreator: vi.fn(async () => venues),
      getExperiencesByVenueIds: vi.fn(async (ids: string[]) => (ids.includes('v-bandido')
        ? [{ id: 'e1', title: 'Bandido 5k', linkedVenueId: 'v-bandido', startDate: '2099-11-01T07:00:00Z', status: 'published' }, ...extraEvents]
        : [])),
      getBookingsByVenueIds: vi.fn(async () => [{ experienceId: 'e1', status: 'fully_paid', ticketQuantity: 3, amount: '54.00', totalPrice: '54.00' }, ...extraBookings]),
    };
    return {
      storage,
      run: routeFunction('/api/venue/sales', { storage, summariseVenueSales, eventPayoutStage, isSlotEventSlug, slotBookingMoney, slotMoneyTotals }, 'get'),
    };
  }

  it('reports the events at the venue owner\'s own venues', async () => {
    const { storage, run } = route([{ id: 'v-bandido', name: 'Bandido Cafe' }]);
    const response = routeResponse();
    await run({ user: { claims: { sub: 'bandido-owner' } } }, response);
    expect(storage.getVenuesByCreator).toHaveBeenCalledWith('bandido-owner');
    expect(response.body).toEqual([expect.objectContaining({ experienceId: 'e1', venueName: 'Bandido Cafe', booked: 3, expected: 3 })]);
  });

  it('gives a time of the venue\'s own slot its money (point 122.8), and an event none', async () => {
    const slotEvent = { id: 's1', slug: 'slot-2099-11-05-1800-ab12cd34', title: 'Morning HIIT', linkedVenueId: 'v-bandido', startDate: '2099-11-05T17:00:00Z', status: 'approved' };
    const { run } = route([{ id: 'v-bandido', name: 'Bandido Cafe' }], [slotEvent], [
      { experienceId: 's1', status: 'confirmed', ticketQuantity: 1, amount: '20.00', totalPrice: '20.00', platformFeeAmount: '4.00' },
      { experienceId: 's1', status: 'confirmed', ticketQuantity: 1, amount: '20.00', totalPrice: '20.00', ticketPlatformFeePct: '15.00' },
      { experienceId: 's1', status: 'refunded', ticketQuantity: 1, amount: '20.00', totalPrice: '20.00', platformFeeAmount: '4.00' },
    ]);
    const response = routeResponse();
    await run({ user: { claims: { sub: 'bandido-owner' } } }, response);
    const slot = response.body.find((row: any) => row.experienceId === 's1');
    expect(slot.slotMoney).toEqual({ paid: 40, fee: 7, venueAmount: 33, addons: 0, spots: 2, bookings: 2 });
    expect(response.body.find((row: any) => row.experienceId === 'e1').slotMoney).toBeNull();
  });

  it('has nothing to show someone without a venue', async () => {
    const { storage, run } = route([]);
    const response = routeResponse();
    await run({ user: { claims: { sub: 'someone' } } }, response);
    expect(response.body).toEqual([]);
    expect(storage.getBookingsByVenueIds).not.toHaveBeenCalled();
  });
});
