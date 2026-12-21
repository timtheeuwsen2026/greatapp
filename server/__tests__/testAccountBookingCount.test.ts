import { describe, expect, it, vi } from 'vitest';
import { bookingClosedMessage } from '@shared/eventLifecycle';
import { countsTowardsGroup, countsTowardsMinimum, groupPaymentPromise } from '@shared/groupCount';
import { isBookingStanding, testBookingNote } from '@shared/participantStatus';
import { routeFunction } from '../../tests/routeHarness';
import * as choices from '@shared/addonChoices';
import { eventFeeRates, feeSnapshotFromMetadata } from '@shared/platformFees';
import { sumBookingTicketQuantity } from '@shared/ticketDeduction';
import { depositAfterDiscount } from '@shared/discountLinks';
import { slotRouteDeps } from "../../tests/slotRouteDeps";

/**
 * Tim, 18 Dec: "When I book a class it gives me the same issues again, that it
 * has zero bookings, whilst I'm also marked as going and having booked."
 *
 * The cause: his account is a test account. Every booking a test account
 * makes, a free one too, is a test booking, which holds a place (Going) but is
 * left out of the minimum and the "N of M" numbers (Tim, 29 Nov). A normal
 * account's free booking counts.
 */

const notASlot = { forExperience: async () => null, holdsCard: () => false, afterBooking: async () => null, bookingMessage: () => null, closedMessage: async () => null };

// "The BookClub Barcelona": free, at least 10, at most 20.
const bookClub = {
  id: 'bookclub', currency: 'eur', price: '0', ticketPlatformFeePct: '15', addonPlatformFeePct: '0',
  requireMinimumParticipants: true, minimumParticipants: 10, mvgMin: 10, maxParticipants: 20, mvgStatus: 'pending',
  ticketSkus: [{ id: 'free', ticketName: 'Free RSVP', pricingMode: 'free_rsvp', pricePerPerson: 0, ticketCapacity: 20 }],
};

function bookFree(testAccount: boolean) {
  const created: any[] = [];
  const createBooking = vi.fn(async (data: any) => {
    const row = { id: `booking-${created.length + 1}`, cancelledAt: null, ...data };
    created.push(row);
    return row;
  });
  const stripe = { paymentIntents: { create: vi.fn(), retrieve: vi.fn() } };
  const storage = {
    getBookingByPaymentIntent: async () => null, getExperience: async () => bookClub,
    getUser: async (id: string) => ({ id, testAccount }), createBooking,
    getBookingsByExperience: async () => created,
    createExperienceMessage: async () => {}, getExperiencePartner: async () => null,
    getPromoterExperienceByShareToken: async () => null, getEventPartnerTracking: async () => null,
    getUserBookings: async () => [], getConfirmedBookings: async () => [],
  };
  const book = routeFunction('createBookingForUser', { ...slotRouteDeps,
    slotEvents: notASlot, bookingClosedMessage, countsTowardsGroup, countsTowardsMinimum, groupPaymentPromise,
    remindPayoutAccountSetup: vi.fn(async () => 0),
    ...choices, eventFeeRates, feeSnapshotFromMetadata, depositAfterDiscount, storage, stripe,
    ensureBookingAccount: async (id: string) => id, parseRequestedTicketQuantity: (v: unknown) => Number(v) || 1,
    getAvailableTicketQuantity: async () => 20, getSoldAddonQuantity: async () => 0,
    resolveCheckoutDiscount: async () => ({ linkId: null, perTicket: 0, reason: null }),
    getDepositSchedule: () => ({ available: false }),
    randomBytes: () => ({ toString: () => 'qr-token' }), sumBookingTicketQuantity,
    sendBookingNotificationsAfterPayment: async () => {},
    hasExperiencePassed: () => false,
    recordAttendanceUnlocks: async () => {},
    db: { update: () => ({ set: () => ({ where: () => ({ catch: () => {} }) }) }) },
    discountLinks: {}, sql: () => ({}), eq: () => ({}),
  });
  return { book, created, stripe };
}

describe('a free booking by a test account (Tim, 18 Dec)', () => {
  it('is a standing test booking: Going, but not in the minimum', async () => {
    const { book, created, stripe } = bookFree(true);
    const result = await book('tim', { experienceId: 'bookclub', ticketSkuId: 'free', ticketQuantity: 1, paymentType: 'full', amount: 0 });

    expect(result.status).toBe(200);
    expect(stripe.paymentIntents.create).not.toHaveBeenCalled();
    const [booking] = created;
    expect(booking).toMatchObject({ status: 'fully_paid', testPayment: true });
    // Going: it holds a place.
    expect(isBookingStanding(booking)).toBe(true);
    expect(countsTowardsGroup(booking)).toBe(true);
    // Not counted: "0 of 10", as Tim saw.
    expect(countsTowardsMinimum(booking)).toBe(false);
    expect(result.body.message).toMatch(/We're at 0\/10 participants/);
  });

  it('counts when a normal account books the same event', async () => {
    const { book, created } = bookFree(false);
    const result = await book('guillaume', { experienceId: 'bookclub', ticketSkuId: 'free', ticketQuantity: 1, paymentType: 'full', amount: 0 });

    expect(result.status).toBe(200);
    expect(created[0]).toMatchObject({ status: 'fully_paid', testPayment: false });
    expect(countsTowardsMinimum(created[0])).toBe(true);
    expect(result.body.message).toMatch(/We're at 1\/10 participants/);
  });
});

describe('My bookings tells the person their own booking is a test booking', () => {
  function enriched(rows: any[]) {
    const storage = {
      getBookingsByUser: async () => rows,
      getPayoutLockedExperienceIds: async () => new Set<string>(),
      getExperience: async () => ({ ...bookClub, title: 'The BookClub Barcelona', status: 'approved' }),
      getMVGProgress: async () => ({ current_participants: 0, minimum_participants: 10, mvg_met: false }),
    };
    return routeFunction('getEnrichedBookingsForUser', {
      storage,
      assessBookingCancellation: () => ({ allowed: true }),
      computeLifecycleStatus: () => 'forming',
    });
  }

  it('sends testPayment as a plain true or false on the person\'s own rows', async () => {
    const list = await enriched([
      { id: 'b1', experienceId: 'bookclub', status: 'fully_paid', testPayment: true, cancelledAt: null, createdAt: '2026-12-17' },
      { id: 'b2', experienceId: 'bookclub', status: 'fully_paid', testPayment: null, cancelledAt: null, createdAt: '2026-12-16' },
    ])('tim');

    expect(list.map((row: any) => row.testPayment)).toEqual([true, false]);
    expect(list[0].experience).toMatchObject({ minimumParticipants: 10, currentParticipants: 0 });
    expect(testBookingNote(list[0], list[0].experience))
      .toBe("Test booking: your account is a test account, so this booking isn't counted in the 0 of 10.");
    expect(testBookingNote(list[1], list[1].experience)).toBeNull();
  });
});
