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
 * Opening your own share link used to make you your own referrer, so your next
 * booking was credited to yourself as promoter (found in the 21 Dec test).
 * Nobody earns a commission on their own booking.
 */

const notASlot = { forExperience: async () => null, holdsCard: () => false, afterBooking: async () => null, bookingMessage: () => null, closedMessage: async () => null };

// "The BookClub Barcelona": free, at least 10, at most 20.
const bookClub = {
  id: 'bookclub', currency: 'eur', price: '0', ticketPlatformFeePct: '15', addonPlatformFeePct: '0',
  requireMinimumParticipants: true, minimumParticipants: 10, mvgMin: 10, maxParticipants: 20, mvgStatus: 'pending',
  ticketSkus: [{ id: 'free', ticketName: 'Free RSVP', pricingMode: 'free_rsvp', pricePerPerson: 0, ticketCapacity: 20 }],
};

function bookFree(referrerOf: Record<string, string>) {
  const created: any[] = [];
  const createBooking = vi.fn(async (data: any) => {
    const row = { id: `booking-${created.length + 1}`, cancelledAt: null, ...data };
    created.push(row);
    return row;
  });
  const stripe = { paymentIntents: { create: vi.fn(), retrieve: vi.fn() } };
  const storage = {
    getBookingByPaymentIntent: async () => null, getExperience: async () => bookClub,
    getUser: async (id: string) => ({ id, testAccount: false, referredByPromoterId: referrerOf[id] ?? null, promoterCode: `CODE-${id}` }), createBooking,
    promoteExperience: vi.fn(async (promoterId: string, experienceId: string) => ({ id: `promo-${promoterId}`, promoterId, experienceId })),
    markReferralClickConverted: vi.fn(async () => {}),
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

describe("a booking's promoter", () => {
  it("is never the person booking, also when their account says they referred themselves", async () => {
    const { book, created } = bookFree({ koper1: "koper1" });
    const result = await book("koper1", { experienceId: "bookclub", ticketSkuId: "free", ticketQuantity: 1, paymentType: "full", amount: 0 });
    expect(result.status).toBe(200);
    expect(created[0].promoterId ?? null).toBeNull();
    expect(created[0].promoterExperienceId ?? null).toBeNull();
  });

  it("is still the person who referred them", async () => {
    const { book, created } = bookFree({ koper1: "rosa" });
    const result = await book("koper1", { experienceId: "bookclub", ticketSkuId: "free", ticketQuantity: 1, paymentType: "full", amount: 0 });
    expect(result.status).toBe(200);
    expect(created[0]).toMatchObject({ promoterId: "rosa" });
  });

  it("is never the person booking when they pass their own code", async () => {
    const { book, created } = bookFree({});
    const result = await book("koper1", { experienceId: "bookclub", ticketSkuId: "free", ticketQuantity: 1, paymentType: "full", amount: 0, promoterId: "koper1" });
    expect(result.status).toBe(200);
    expect(created[0].promoterId ?? null).toBeNull();
  });
});
