import { beforeEach, describe, expect, it, vi } from "vitest";
import { bookingClosedMessage } from "@shared/eventLifecycle";
import { countsTowardsGroup, countsTowardsMinimum, groupPaymentPromise } from "@shared/groupCount";
import * as choices from "@shared/addonChoices";
import { getTicketAddon } from "@shared/ticketAddons";
import { eventFeeRates, feeSnapshotFromMetadata } from "@shared/platformFees";
import { sumBookingTicketQuantity } from "@shared/ticketDeduction";
import { depositAfterDiscount } from "@shared/discountLinks";
import * as policy from "@shared/bookingCancellation";
import {
  SLOT_POLICY_REQUIRED_MESSAGE,
  slotBookingPolicy,
  slotCheckoutMetadata,
  slotCheckoutRefusal,
} from "@shared/slotRefundPolicy";
import { routeFunction, routeResponse } from "../../tests/routeHarness";
import { DEFAULT_SLOT_FEE_SETTINGS } from "@shared/slotFees";
import { slotRouteDeps } from "../../tests/slotRouteDeps";

vi.mock("../db", () => ({ db: {} }));
const slotFees = await import("../slotFeeSettings");

/**
 * Refund policy per venue slot (Tim, 122.4), through the real checkout,
 * booking and cancel code in routes.ts with Stripe and the database replaced:
 *   - the tick box is required on the server before any payment is set up;
 *   - the booking keeps the policy it was paid under;
 *   - a participant who cancels is refunded only on a flexible slot in time;
 *     otherwise the spot is freed and the money kept for the venue.
 */

const SLOT = {
  id: "slot-1", venueId: "reboot", title: "Hyrox class", startTime: "18:00", endTime: "19:00", spots: 9,
  pricePerPerson: "16", currency: "EUR", ticketType: "paid", refundPolicy: "non_refundable", refundHours: null,
};
const TICKET = { id: "slot", ticketName: "18:00 to 19:00", pricingMode: "fixed", pricePerPerson: 16, depositPerPerson: 0, ticketCapacity: 9 };

function slotHooks(slot: Record<string, unknown> = SLOT) {
  const found = { link: { slotId: "slot-1", day: "2026-12-24", startTime: "18:00", experienceId: "exp-1" }, slot };
  return {
    found,
    slotEvents: {
      forExperience: vi.fn(async () => found),
      holdsCard: vi.fn(() => false),
      afterBooking: vi.fn(async () => ({ groupMet: true, justMet: false, count: 0, minimum: null, deadline: null })),
      bookingMessage: vi.fn(() => null),
      checkoutRefusal: slotCheckoutRefusal,
      checkoutMetadata: slotCheckoutMetadata,
      bookingPolicy: slotBookingPolicy,
      // The cut-off and cancelled-date gate at payment (122.3); open here.
      closedMessage: vi.fn(async () => null),
    },
  };
}

// Great's fee on the slot (122.1), with the starting bands in place of the database.
const feeDeps = {
  slotBookingFee: (venueId: string, price: number, spots: number) => slotFees.slotBookingFee(venueId, price, spots, async () => DEFAULT_SLOT_FEE_SETTINGS),
  slotFeeForBooking: (input: any) => slotFees.slotFeeForBooking(input, async () => DEFAULT_SLOT_FEE_SETTINGS),
  slotFeeMetadata: slotFees.slotFeeMetadata,
};

function event(overrides: Record<string, unknown> = {}) {
  return {
    id: "exp-1", slug: "slot-2026-12-24-1800-ab12cd34", currency: "eur", ticketPlatformFeePct: "15", addonPlatformFeePct: "0",
    ticketSkus: [TICKET], requireMinimumParticipants: false, mvgStatus: "pending", status: "approved", ...overrides,
  };
}

// ── The tick box, on the server ─────────────────────────────────────────────

function intentRoute(slotEvents: any) {
  const create = vi.fn(async (_data: any) => ({ id: "pi_1", client_secret: "pi_1_secret" }));
  const route = routeFunction("/api/create-payment-intent", { ...slotRouteDeps,
    slotEvents, ...feeDeps, bookingClosedMessage, getOrCreateStripeCustomer: vi.fn(async () => "cus_buyer"),
    ...choices, getTicketAddon, eventFeeRates, depositAfterDiscount,
    stripe: { paymentIntents: { create } },
    storage: { getExperience: async () => event(), getAcceptedVenueContractForExperience: async () => null },
    parseRequestedTicketQuantity: (v: unknown) => Number(v) || 1,
    hasExperiencePassed: () => false, getAvailableTicketQuantity: async () => 9,
    getSoldAddonQuantity: async () => 0, resolveCheckoutDiscount: async () => ({ linkId: null, perTicket: 0, reason: null }),
    getDepositSchedule: () => ({ available: false }), getStripeMinimumChargeMinorUnits: () => 50,
  }, "post");
  return { route, create };
}

describe("paying for a slot time", () => {
  it("is refused without the tick box, before any payment exists", async () => {
    const { route, create } = intentRoute(slotHooks().slotEvents);
    const response = routeResponse();
    await route({ user: { claims: { sub: "buyer" } }, body: { experienceId: "exp-1", ticketSkuId: "slot", ticketQuantity: 1 } }, response);
    expect(response.statusCode).toBe(400);
    expect(response.body).toEqual({ message: SLOT_POLICY_REQUIRED_MESSAGE, code: "slot_policy_required" });
    expect(create).not.toHaveBeenCalled();
  });

  it("stamps the policy the participant accepted on the payment", async () => {
    const { route, create } = intentRoute(slotHooks({ ...SLOT, refundPolicy: "flexible", refundHours: 24 }).slotEvents);
    const response = routeResponse();
    await route({ user: { claims: { sub: "buyer" } }, body: { experienceId: "exp-1", ticketSkuId: "slot", ticketQuantity: 1, acceptSlotPolicy: true } }, response);
    expect(response.statusCode).toBe(200);
    expect(create.mock.calls[0][0].metadata).toMatchObject({ slotRefundPolicy: "flexible", slotRefundHours: "24" });
    expect(Date.parse(create.mock.calls[0][0].metadata.slotPolicyAcceptedAt)).toBeGreaterThan(0);
  });
});

// ── The booking keeps the policy ────────────────────────────────────────────

function bookingFunction(slotEvents: any, metadata: Record<string, string>) {
  const createBooking = vi.fn(async (data: any) => ({ id: "booking-1", userId: "buyer", ...data }));
  const intent = {
    id: "pi_1", status: "succeeded", amount: 1600, currency: "eur",
    metadata: { experienceId: "exp-1", userId: "buyer", ticketSkuId: "slot", ticketQuantity: "1", unitPrice: "16", ticketPlatformFeePct: "15", addonPlatformFeePct: "0", ...metadata },
  };
  const stripe = { paymentIntents: { create: vi.fn(), retrieve: vi.fn(async () => intent), capture: vi.fn() } };
  const storage = {
    getBookingByPaymentIntent: async () => null, getExperience: async () => event(),
    getUser: async () => null, createBooking, getBookingsByExperience: async () => [],
    createExperienceMessage: async () => {}, getExperiencePartner: async () => null,
    getPromoterExperienceByShareToken: async () => null, getEventPartnerTracking: async () => null,
  };
  const finalize = routeFunction("createBookingForUser", { ...slotRouteDeps,
    slotEvents, ...feeDeps, bookingClosedMessage, countsTowardsGroup, countsTowardsMinimum, groupPaymentPromise,
    remindPayoutAccountSetup: vi.fn(async () => 0), completeMVGSuccess: vi.fn(),
    ...choices, eventFeeRates, feeSnapshotFromMetadata, depositAfterDiscount, storage, stripe,
    ensureBookingAccount: async (id: string) => id, parseRequestedTicketQuantity: (v: unknown) => Number(v) || 1,
    getAvailableTicketQuantity: async () => 9, getSoldAddonQuantity: async () => 0,
    resolveCheckoutDiscount: async () => ({ linkId: null, perTicket: 0, reason: null }), getDepositSchedule: () => ({ available: false }),
    randomBytes: () => ({ toString: () => "qr-token" }), sumBookingTicketQuantity,
    sendBookingNotificationsAfterPayment: vi.fn(async () => {}), hasExperiencePassed: () => false,
    broadcastMVGUpdate: () => {}, recordAttendanceUnlocks: async () => {},
  });
  return { finalize, createBooking };
}

const PAID = { experienceId: "exp-1", ticketSkuId: "slot", ticketQuantity: 1, paymentType: "full", amount: 16, stripePaymentIntentId: "pi_1" };

describe("a new booking of a slot time", () => {
  it("stores the policy the payment was stamped with, and when it was accepted", async () => {
    // The venue made the slot non-refundable after this person paid under flexible.
    const { slotEvents } = slotHooks();
    const { finalize, createBooking } = bookingFunction(slotEvents, {
      slotRefundPolicy: "flexible", slotRefundHours: "24", slotPolicyAcceptedAt: "2026-12-21T10:00:00.000Z",
    });
    const result = await finalize("buyer", PAID);
    expect(result.status).toBe(200);
    expect(createBooking).toHaveBeenCalledWith(expect.objectContaining({
      refundPolicy: "flexible", refundHours: 24, policyAcceptedAt: new Date("2026-12-21T10:00:00.000Z"),
    }), expect.anything());
  });

  it("is refused when there is no payment and no tick", async () => {
    const { slotEvents } = slotHooks({ ...SLOT, pricePerPerson: "0", ticketType: "pwyw" });
    const { finalize, createBooking } = bookingFunction(slotEvents, {});
    const result = await finalize("buyer", { ...PAID, amount: 0, stripePaymentIntentId: null });
    expect(result).toMatchObject({ status: 400, body: { message: SLOT_POLICY_REQUIRED_MESSAGE } });
    expect(createBooking).not.toHaveBeenCalled();
  });
});

// ── The participant cancels ─────────────────────────────────────────────────

// Thu 24 Dec 2026, 18:00 in Barcelona.
const EARLY = new Date("2026-12-22T12:00:00Z");
const LATE = new Date("2026-12-24T09:00:00Z");

let row: any;
let experience: any;
let stripe: any;
let storage: any;
let settleCancelledBooking: ReturnType<typeof vi.fn>;

function seed(booking: Record<string, unknown>, overrides: Record<string, unknown> = {}) {
  row = {
    id: "booking-1", userId: "buyer", experienceId: "exp-1", status: "fully_paid", cancelledAt: null,
    attendanceStatus: "unknown", addonRedeemedAt: null, commissionStatus: null,
    stripePaymentIntentId: "pi_live_1", balancePaymentIntentId: null, depositCapturedAt: null, depositStatus: null,
    amount: "16.00", totalPrice: "16.00", isDepositOnly: false, balancePaid: true, balanceAmount: "0.00", ticketQuantity: 1,
    refundPolicy: "non_refundable", refundHours: null, keepPaymentOnCancel: false,
    ...booking,
  };
  experience = {
    ...event(), title: "Hyrox class", archivedAt: null, startDate: new Date("2026-12-24T12:00:00Z"), endDate: new Date("2026-12-24T12:00:00Z"),
    startTime: "18:00", endTime: "19:00", city: "Barcelona", creatorId: "venue-owner", ...overrides,
  };
}

function intent(status: string, overrides: Record<string, unknown> = {}) {
  return {
    id: "pi_live_1", status, capture_method: status === "requires_capture" ? "manual" : "automatic",
    amount: 1600, amount_capturable: status === "requires_capture" ? 1600 : 0, amount_received: status === "succeeded" ? 1600 : 0,
    currency: "eur", ...overrides,
  };
}

beforeEach(() => {
  stripe = {
    paymentIntents: {
      retrieve: vi.fn(async (id: string) => intent("succeeded", { id })),
      cancel: vi.fn(async (id: string) => ({ id, status: "canceled" })),
    },
    refunds: { create: vi.fn(async (params: any) => ({ id: "re_1", amount: 1600, payment_intent: params.payment_intent })) },
  };
  storage = {
    getBooking: vi.fn(async (id: string) => (row && row.id === id ? { ...row } : undefined)),
    getExperience: vi.fn(async () => ({ ...experience })),
    getPayoutLockedExperienceIds: vi.fn(async () => new Set()),
    // The same locked re-check as the real one, and the same write.
    cancelActiveBooking: vi.fn(async (_id: string, _experienceId: string, options: any = {}) => {
      const refused = policy.lockedCancellationRefusal({
        booking: row, experience, refundPlanned: !!options.refundPlanned,
        holdReleasePlanned: !!options.holdReleasePlanned, slotRefund: !!options.slotRefund,
      });
      if (refused) return { booking: null, refused };
      row = { ...row, status: "cancelled", cancelledAt: new Date(), ...(options.keepPayment ? { keepPaymentOnCancel: true } : {}) };
      return { booking: { ...row }, refused: null };
    }),
    revertBookingCancellation: vi.fn(),
    restoreGroupCapturedBooking: vi.fn(),
    updateBooking: vi.fn(async (_id: string, updates: any) => {
      row = { ...row, ...updates };
      return { ...row };
    }),
  };
  settleCancelledBooking = vi.fn(async () => {});
});

async function cancelAt(now: Date) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  try {
    const returnCancelledBookingPayment = routeFunction("returnCancelledBookingPayment", { stripe });
    const route = routeFunction("/api/bookings/:id/cancel", {
      storage, stripe, resolveCurrentUserId: () => "buyer", returnCancelledBookingPayment, settleCancelledBooking, ...policy,
    }, "post");
    const res = routeResponse();
    await route({ params: { id: "booking-1" } }, res);
    return res;
  } finally {
    vi.useRealTimers();
  }
}

describe("a participant cancelling a slot booking", () => {
  it("is refunded in full on a flexible slot cancelled in time", async () => {
    seed({ refundPolicy: "flexible", refundHours: 24 });
    const res = await cancelAt(EARLY);
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ outcome: "refunded", amountReturned: 16 });
    expect(stripe.refunds.create).toHaveBeenCalledWith(expect.objectContaining({ payment_intent: "pi_live_1" }), expect.anything());
    expect(storage.cancelActiveBooking).toHaveBeenCalledWith("booking-1", "exp-1", expect.objectContaining({ refundPlanned: true, slotRefund: true, keepPayment: false }));
    expect(row).toMatchObject({ status: "cancelled", keepPaymentOnCancel: false, depositStatus: "refunded" });
    expect(settleCancelledBooking).toHaveBeenCalledWith(expect.objectContaining({ outcome: "refunded", slotTerms: expect.objectContaining({ refundPolicy: "flexible" }) }));
  });

  it("gets no refund on a flexible slot after the deadline: the spot is freed and the money kept", async () => {
    seed({ refundPolicy: "flexible", refundHours: 24 });
    const res = await cancelAt(LATE);
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ outcome: "no_refund", amountReturned: 0, amountKept: 16 });
    expect(stripe.refunds.create).not.toHaveBeenCalled();
    expect(stripe.paymentIntents.cancel).not.toHaveBeenCalled();
    expect(row).toMatchObject({ status: "cancelled", keepPaymentOnCancel: true });
    // The spot is free again: the booking no longer holds a place.
    expect(countsTowardsGroup(row)).toBe(false);
    expect(settleCancelledBooking).toHaveBeenCalledWith(expect.objectContaining({ outcome: "no_refund", amountKept: 16 }));
  });

  it("gets no refund on a non-refundable slot, however early", async () => {
    seed({ refundPolicy: "non_refundable" });
    const res = await cancelAt(EARLY);
    expect(res.body).toMatchObject({ outcome: "no_refund", amountKept: 16 });
    expect(stripe.refunds.create).not.toHaveBeenCalled();
    expect(row).toMatchObject({ status: "cancelled", keepPaymentOnCancel: true });
    expect(countsTowardsGroup(row)).toBe(false);
  });

  it("reads the policy and its hours from the booking's own copy", async () => {
    // The cancel never reads the slot: the copy made at checkout is what counts.
    seed({ refundPolicy: "flexible", refundHours: 1 });
    const res = await cancelAt(EARLY);
    expect(res.body.outcome).toBe("refunded");
  });

  it("releases a card hold (a minimum group not reached), charging nothing", async () => {
    seed({ status: "pending" }, { requireMinimumParticipants: true });
    stripe.paymentIntents.retrieve.mockImplementation(async (id: string) => intent("requires_capture", { id }));
    const res = await cancelAt(EARLY);
    expect(res.body).toMatchObject({ outcome: "hold_released", amountReturned: 16 });
    expect(stripe.paymentIntents.cancel).toHaveBeenCalled();
    expect(stripe.refunds.create).not.toHaveBeenCalled();
    expect(row.keepPaymentOnCancel).toBe(false);
  });

  it("can't cancel once the slot has started, or once checked in", async () => {
    seed({});
    const started = await cancelAt(new Date("2026-12-24T17:05:00Z"));
    expect(started.statusCode).toBe(409);
    expect(started.body.code).toBe("started");
    seed({ attendanceStatus: "attended" });
    const checkedIn = await cancelAt(EARLY);
    expect(checkedIn.statusCode).toBe(409);
    expect(checkedIn.body.code).toBe("attended");
    expect(storage.cancelActiveBooking).not.toHaveBeenCalled();
  });

  it("leaves a normal paid ticket final, as before", async () => {
    seed({ refundPolicy: null }, { slug: "sunday-5k" });
    const res = await cancelAt(EARLY);
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe("paid_final");
    expect(storage.cancelActiveBooking).not.toHaveBeenCalled();
  });
});
