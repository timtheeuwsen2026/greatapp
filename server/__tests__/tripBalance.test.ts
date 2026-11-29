import { describe, expect, it, vi } from "vitest";
import {
  chargeBalanceWithSavedCard,
  openBalanceCheckout,
  processTripBalances,
  sendBalanceReminder,
  type BalanceBooking,
  type BalanceTrip,
  type TripBalanceContext,
} from "../tripBalance";

// Stripe is never reached: every call goes to these mocks.

const DAY = 24 * 60 * 60 * 1000;
const now = new Date("2026-12-01T09:00:00Z");

function booking(overrides: Partial<BalanceBooking> = {}): BalanceBooking {
  return {
    id: "b1",
    experienceId: "trip-1",
    userId: "u1",
    status: "deposit_paid",
    isDepositOnly: true,
    balancePaid: false,
    balanceAmount: "400.00",
    balanceDueDate: new Date(now.getTime() - 60 * 1000),
    totalPrice: "500.00",
    stripePaymentIntentId: "pi_deposit",
    balanceChargeStatus: null,
    balanceLinkToken: null,
    balanceCheckoutSessionId: null,
    ...overrides,
  };
}

const trip: BalanceTrip = {
  id: "trip-1",
  title: "Surf week in Ericeira",
  currency: "eur",
  status: "published",
  startDate: new Date(now.getTime() + 14 * DAY - 60 * 60 * 1000),
};

function context(overrides: { create?: any; claim?: boolean; deposit?: any; session?: any } = {}) {
  const stripe = {
    paymentIntents: {
      retrieve: vi.fn(async () => overrides.deposit ?? { id: "pi_deposit", status: "succeeded", customer: "cus_1", payment_method: "pm_1" }),
      create: overrides.create ?? vi.fn(async () => ({ id: "pi_balance", status: "succeeded" })),
      cancel: vi.fn(async () => ({})),
    },
    checkout: {
      sessions: {
        create: vi.fn(async () => ({ id: "cs_new", url: "https://checkout.stripe.test/cs_new", status: "open" })),
        retrieve: vi.fn(async () => overrides.session ?? { id: "cs_old", status: "expired", url: null }),
      },
    },
  };
  const store = {
    claimCharge: vi.fn(async () => overrides.claim ?? true),
    markCharge: vi.fn(async () => undefined),
    recordPaid: vi.fn(async () => true),
    linkToken: vi.fn(async () => "a".repeat(48)),
    setCheckoutSession: vi.fn(async () => undefined),
  };
  const mailer = { send: vi.fn(async () => undefined) };
  const ctx: TripBalanceContext = {
    stripe: stripe as any,
    store,
    mailer,
    baseUrl: "https://great.test",
    getUser: async () => ({ email: "ana@example.com", firstName: "Ana" }),
  };
  return { ctx, stripe, store, mailer };
}

describe("charging the balance to the card saved with the deposit", () => {
  it("charges the saved card once, off-session, and records the balance as paid", async () => {
    const { ctx, stripe, store, mailer } = context();
    await expect(chargeBalanceWithSavedCard(booking(), trip, ctx, now)).resolves.toBe("charged");
    expect(stripe.paymentIntents.create).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 40000, currency: "eur", customer: "cus_1", payment_method: "pm_1", off_session: true, confirm: true,
        metadata: expect.objectContaining({ bookingId: "b1", paymentType: "balance_payment", source: "saved_card" }) }),
      { idempotencyKey: "trip-balance-charge:b1" },
    );
    expect(store.recordPaid).toHaveBeenCalledWith("b1", "pi_balance");
    expect(mailer.send).not.toHaveBeenCalled();
  });

  it("never charges when another run already claimed the booking", async () => {
    const { ctx, stripe } = context({ claim: false });
    await expect(chargeBalanceWithSavedCard(booking(), trip, ctx, now)).resolves.toBe("skipped");
    expect(stripe.paymentIntents.create).not.toHaveBeenCalled();
  });

  it("never tries a second time after a failed charge", async () => {
    const { ctx, stripe, store } = context();
    await expect(chargeBalanceWithSavedCard(booking({ balanceChargeStatus: "failed" }), trip, ctx, now)).resolves.toBe("skipped");
    expect(store.claimCharge).not.toHaveBeenCalled();
    expect(stripe.paymentIntents.create).not.toHaveBeenCalled();
  });

  it("emails a payment link when the card is declined", async () => {
    const declined = vi.fn(async () => { throw Object.assign(new Error("Your card was declined."), { code: "card_declined" }); });
    const { ctx, store, mailer } = context({ create: declined });
    await expect(chargeBalanceWithSavedCard(booking(), trip, ctx, now)).resolves.toBe("failed");
    expect(store.markCharge).toHaveBeenCalledWith("b1", { status: "failed", error: "card_declined" });
    expect(mailer.send).toHaveBeenCalledWith(expect.objectContaining({
      to: "ana@example.com",
      eventKey: "trip_balance_charge_failed:b1",
      ctaHref: `https://great.test/api/trip-balance/pay/${"a".repeat(48)}`,
    }));
  });

  it("falls back to the link when the bank asks the customer to confirm, and lets the stuck payment go", async () => {
    const needsAuth = vi.fn(async () => {
      throw Object.assign(new Error("Authentication required"), { code: "authentication_required", payment_intent: { id: "pi_stuck" } });
    });
    const { ctx, stripe, mailer } = context({ create: needsAuth });
    await expect(chargeBalanceWithSavedCard(booking(), trip, ctx, now)).resolves.toBe("failed");
    expect(stripe.paymentIntents.cancel).toHaveBeenCalledWith("pi_stuck");
    expect(mailer.send).toHaveBeenCalledTimes(1);
  });

  it("sends the link straight away for a deposit paid without a saved card", async () => {
    const { ctx, stripe, store } = context({ deposit: { id: "pi_deposit", status: "succeeded", customer: null, payment_method: "pm_1" } });
    await expect(chargeBalanceWithSavedCard(booking(), trip, ctx, now)).resolves.toBe("failed");
    expect(stripe.paymentIntents.create).not.toHaveBeenCalled();
    expect(store.markCharge).toHaveBeenCalledWith("b1", { status: "failed", error: "no_saved_card" });
  });

  it("leaves a cancelled or fully paid booking alone", async () => {
    const { ctx, store } = context();
    await expect(chargeBalanceWithSavedCard(booking({ cancelledAt: now }), trip, ctx, now)).resolves.toBe("skipped");
    await expect(chargeBalanceWithSavedCard(booking({ balancePaid: true }), trip, ctx, now)).resolves.toBe("skipped");
    expect(store.claimCharge).not.toHaveBeenCalled();
  });
});

describe("reminders 14 and 3 days before the trip", () => {
  it("says the amount and the day the card is charged, once per stage", async () => {
    const { ctx, mailer } = context();
    const due = new Date("2026-12-04T09:00:00Z");
    await expect(sendBalanceReminder(booking({ balanceDueDate: due }), trip, ctx, now)).resolves.toBe(14);
    const [[sent]] = mailer.send.mock.calls as any;
    expect(sent.eventKey).toBe("trip_balance_reminder:b1:14");
    expect(sent.email.bodyText).toContain("€400.00");
    expect(sent.email.bodyText).toContain("Fri 4 Dec");
    expect(sent.ctaHref).toBeNull();
  });

  it("sends the link 3 days before when the charge failed", async () => {
    const { ctx, mailer } = context();
    const soon = { ...trip, startDate: new Date(now.getTime() + 2 * DAY) };
    await expect(sendBalanceReminder(booking({ balanceChargeStatus: "failed" }), soon, ctx, now)).resolves.toBe(3);
    const [[sent]] = mailer.send.mock.calls as any;
    expect(sent.eventKey).toBe("trip_balance_reminder:b1:3");
    expect(sent.email.subject).toContain("Action needed");
    expect(sent.ctaHref).toContain("/api/trip-balance/pay/");
  });

  it("sends nothing more than 14 days out, or once the balance is paid", async () => {
    const { ctx, mailer } = context();
    const far = { ...trip, startDate: new Date(now.getTime() + 20 * DAY) };
    await expect(sendBalanceReminder(booking(), far, ctx, now)).resolves.toBeNull();
    await expect(sendBalanceReminder(booking({ balancePaid: true }), trip, ctx, now)).resolves.toBeNull();
    expect(mailer.send).not.toHaveBeenCalled();
  });

  it("reminds before it charges in one pass", async () => {
    const { ctx, mailer, stripe } = context();
    const order: string[] = [];
    mailer.send.mockImplementation(async () => { order.push("reminder"); });
    stripe.paymentIntents.create.mockImplementation(async () => { order.push("charge"); return { id: "pi_balance", status: "succeeded" }; });
    const result = await processTripBalances([{ booking: booking(), trip }], ctx, now);
    expect(order).toEqual(["reminder", "charge"]);
    expect(result).toEqual({ reminders: 1, charged: 1, failed: 0 });
  });
});

describe("the payment link", () => {
  it("opens one Stripe Checkout for exactly the balance, tied to the booking", async () => {
    const { ctx, stripe, store } = context();
    const outcome = await openBalanceCheckout(booking({ balanceChargeStatus: "failed" }), trip, ctx);
    expect(outcome).toEqual({ redirect: "https://checkout.stripe.test/cs_new" });
    expect(stripe.checkout.sessions.create).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "payment",
        customer: "cus_1",
        metadata: expect.objectContaining({ type: "trip_balance", bookingId: "b1" }),
        payment_intent_data: { metadata: expect.objectContaining({ bookingId: "b1", paymentType: "balance_payment", source: "payment_link" }) },
        line_items: [expect.objectContaining({ price_data: expect.objectContaining({ unit_amount: 40000, currency: "eur" }) })],
      }),
      { idempotencyKey: "trip-balance-link:b1:first" },
    );
    expect(store.setCheckoutSession).toHaveBeenCalledWith("b1", "cs_new");
  });

  it("reuses a session that is still open instead of making a second one", async () => {
    const { ctx, stripe } = context({ session: { id: "cs_old", status: "open", url: "https://checkout.stripe.test/cs_old" } });
    const outcome = await openBalanceCheckout(booking({ balanceChargeStatus: "failed", balanceCheckoutSessionId: "cs_old" }), trip, ctx);
    expect(outcome).toEqual({ redirect: "https://checkout.stripe.test/cs_old" });
    expect(stripe.checkout.sessions.create).not.toHaveBeenCalled();
  });

  it("never opens a payment page for a balance that is paid, or just paid", async () => {
    const { ctx, stripe } = context({ session: { id: "cs_old", status: "complete", url: null } });
    await expect(openBalanceCheckout(booking({ balancePaid: true }), trip, ctx)).resolves.toEqual({ redirect: "https://great.test/my-bookings?balance=paid" });
    await expect(openBalanceCheckout(booking({ balanceChargeStatus: "failed", balanceCheckoutSessionId: "cs_old" }), trip, ctx))
      .resolves.toEqual({ redirect: "https://great.test/my-bookings?balance=paid" });
    expect(stripe.checkout.sessions.create).not.toHaveBeenCalled();
  });
});
