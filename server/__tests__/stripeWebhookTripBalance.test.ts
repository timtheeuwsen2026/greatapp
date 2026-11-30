import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Deposit trips (29 Nov): the balance paid by the saved card or the payment
 * link is recorded on its booking, and a failed balance charge never fails the
 * booking (the deposit still holds the place).
 */

const updateBookingStatus = vi.fn(async () => ({}));
const finalizeBookingFromPaymentIntent = vi.fn(async () => ({ created: false }));
const recordTripBalancePaid = vi.fn(async () => true);
const handleSavedCardBalanceFailed = vi.fn(async () => {});

vi.mock("../storage", () => ({
  storage: {
    getBookingByPaymentIntent: async () => undefined,
    getBooking: async () => ({ id: "b1", experienceId: "trip-1", status: "deposit_paid", balancePaid: true, balancePaymentIntentId: "pi_x" }),
    updateBookingStatus,
    getExperience: async () => ({ id: "trip-1", endDate: new Date("2027-01-10"), requireMinimumParticipants: false }),
    getPaidBookings: async () => [],
  },
}));
vi.mock("../db", () => ({ db: {} }));
vi.mock("../payout-scheduler", () => ({ scheduleExperiencePayout: vi.fn(async () => {}) }));
vi.mock("../venuePayouts", () => ({ resolveVenuePayoutAccount: async () => null }));
vi.mock("../notifications", () => ({ notificationService: {}, formatPromotionDealSummary: () => "" }));
vi.mock("../bookingEmailOrchestrator", () => ({ sendBookingNotificationsAfterPayment: vi.fn(async () => {}) }));
vi.mock("../bookingFinalizer", () => ({ finalizeBookingFromPaymentIntent }));
vi.mock("../trip-balance-scheduler", () => ({ recordTripBalancePaid, handleSavedCardBalanceFailed }));

const { handleStripeWebhook } = await import("../stripe-webhook");

const balanceMeta = (source: string) => ({
  bookingId: "b1", experienceId: "trip-1", userId: "u1", paymentType: "balance_payment", isBalancePayment: "true", source,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("a deposit trip's balance in the webhook", () => {
  it("records a balance paid through the payment link, never rebuilding a booking from it", async () => {
    await handleStripeWebhook({ type: "payment_intent.succeeded", data: { object: { id: "pi_x", metadata: balanceMeta("payment_link") } } } as any, {} as any);
    expect(recordTripBalancePaid).toHaveBeenCalledWith("b1", "pi_x");
    expect(finalizeBookingFromPaymentIntent).not.toHaveBeenCalled();
    expect(updateBookingStatus).not.toHaveBeenCalled();
  });

  it("records it from the completed Checkout too, idempotently", async () => {
    await handleStripeWebhook({
      type: "checkout.session.completed",
      data: { object: { id: "cs_1", payment_status: "paid", payment_intent: "pi_x", metadata: { ...balanceMeta("payment_link"), type: "trip_balance" } } },
    } as any, {} as any);
    expect(recordTripBalancePaid).toHaveBeenCalledWith("b1", "pi_x");
  });

  it("sends the payment link when a saved-card charge fails later, and keeps the booking", async () => {
    await handleStripeWebhook({
      type: "payment_intent.payment_failed",
      data: { object: { id: "pi_y", metadata: balanceMeta("saved_card"), last_payment_error: { code: "card_declined" } } },
    } as any, {} as any);
    expect(handleSavedCardBalanceFailed).toHaveBeenCalledWith("b1", "card_declined");
    expect(updateBookingStatus).not.toHaveBeenCalled();
  });

  it("does not fail the booking when a try on the Checkout page is declined", async () => {
    await handleStripeWebhook({
      type: "payment_intent.payment_failed",
      data: { object: { id: "pi_z", metadata: balanceMeta("payment_link"), last_payment_error: { code: "card_declined" } } },
    } as any, {} as any);
    expect(handleSavedCardBalanceFailed).not.toHaveBeenCalled();
    expect(updateBookingStatus).not.toHaveBeenCalled();
  });
});
