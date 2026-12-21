import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A venue slot booking cancelled without a refund (keepPaymentOnCancel,
 * 122.4) still counts for the venue's payout. When its money is refunded by
 * hand in Stripe, charge.refunded must take it out of the payout: it used to
 * skip every cancelled booking, so the refunded money was still paid out.
 */

let booking: any;
const updateBookingStatus = vi.fn(async () => ({}));
const scheduleExperiencePayout = vi.fn(async () => {});
const updates = vi.hoisted(() => ({ calls: [] as any[] }));

vi.mock("../storage", () => ({
  storage: {
    getBookingByPaymentIntent: async () => booking,
    updateBookingStatus,
    getExperience: async () => ({ id: "exp-24", endDate: new Date("2026-12-24T12:00:00Z"), requireMinimumParticipants: false, mvgEnabled: false }),
    getPaidBookings: async () => [],
  },
}));
vi.mock("../db", () => ({
  db: {
    update: () => ({ set: (values: any) => ({ where: async () => { updates.calls.push(values); } }) }),
  },
}));
vi.mock("../payout-scheduler", () => ({ scheduleExperiencePayout }));
vi.mock("../venuePayouts", () => ({ resolveVenuePayoutAccount: async () => null }));
vi.mock("../notifications", () => ({ notificationService: {}, formatPromotionDealSummary: () => "" }));
vi.mock("../bookingEmailOrchestrator", () => ({ sendBookingNotificationsAfterPayment: vi.fn() }));
vi.mock("../bookingFinalizer", () => ({ finalizeBookingFromPaymentIntent: async () => ({ created: false }) }));
vi.mock("../commissionService", () => ({ updateCommissionStatus: vi.fn() }));

const { handleStripeWebhook } = await import("../stripe-webhook");

function refunded(amountRefunded = 2000) {
  return {
    type: "charge.refunded",
    data: { object: { id: "ch_1", payment_intent: "pi_live_1", amount_captured: 2000, amount_refunded: amountRefunded } },
  } as any;
}

beforeEach(() => {
  vi.clearAllMocks();
  updates.calls = [];
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("charge.refunded on a slot booking kept under its refund policy", () => {
  it("stops counting it for the payout and re-totals the payout", async () => {
    booking = { id: "b-kept", experienceId: "exp-24", status: "cancelled", cancelledAt: new Date(), keepPaymentOnCancel: true, depositStatus: null };
    await handleStripeWebhook(refunded(), {} as any);
    expect(updates.calls).toEqual([{ keepPaymentOnCancel: false, depositStatus: "refunded" }]);
    expect(scheduleExperiencePayout).toHaveBeenCalledWith("exp-24", expect.any(Date), 0);
    expect(updateBookingStatus).not.toHaveBeenCalled();
  });

  it("leaves it counted after a partial refund", async () => {
    booking = { id: "b-kept", experienceId: "exp-24", status: "cancelled", cancelledAt: new Date(), keepPaymentOnCancel: true, depositStatus: null };
    await handleStripeWebhook(refunded(500), {} as any);
    expect(updates.calls).toEqual([]);
    expect(scheduleExperiencePayout).not.toHaveBeenCalled();
  });

  it("does nothing more for one already refunded (the venue cancelled the date)", async () => {
    booking = { id: "b-kept", experienceId: "exp-24", status: "cancelled", cancelledAt: new Date(), keepPaymentOnCancel: false, depositStatus: "refunded" };
    await handleStripeWebhook(refunded(), {} as any);
    expect(updates.calls).toEqual([]);
    expect(updateBookingStatus).not.toHaveBeenCalled();
  });

  it("still marks an ordinary paid booking refunded", async () => {
    booking = { id: "b-1", experienceId: "exp-24", status: "fully_paid", cancelledAt: null, keepPaymentOnCancel: false };
    await handleStripeWebhook(refunded(), {} as any);
    expect(updateBookingStatus).toHaveBeenCalledWith("b-1", "refunded");
  });
});
