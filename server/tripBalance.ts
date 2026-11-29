/**
 * Deposit trips (Tim, 29 Nov): the balance is charged to the card saved with
 * the deposit; when that fails the participant gets a payment link; and
 * everyone with an unpaid balance is reminded 14 and 3 days before the trip.
 *
 * Before this, nothing charged the balance of a deposit booking: the deposit
 * PaymentIntent had no Stripe customer (so the card could not be reused) and
 * participants could only pay the rest by hand from My Bookings.
 *
 * Safe to run again at any point:
 *  - a booking's automatic charge is claimed in the database first
 *    (balance_charge_status null -> processing), so two runs cannot both
 *    charge it, and it is tried once only;
 *  - the charge carries a Stripe idempotency key per booking;
 *  - the payment link is one token per booking, and opening it reuses the
 *    Checkout session that is still open instead of making another;
 *  - recording the balance as paid only changes a booking whose balance is
 *    still unpaid, so the webhook and this module can both report it.
 *
 * Stripe and the database are passed in (TripBalanceContext), so the tests
 * run with mocks and never reach Stripe.
 */

import { randomBytes } from "node:crypto";
import {
  balanceChargeDue,
  balanceChargeFailedEmail,
  balanceReminderEmail,
  balanceReminderStage,
  formatBalanceMoney,
  owesBalance,
  type BalanceEmail,
} from "@shared/tripBalance";

export type BalanceBooking = {
  id: string;
  experienceId: string;
  userId: string | null;
  status: string | null;
  cancelledAt?: Date | string | null;
  isDepositOnly?: boolean | null;
  balancePaid?: boolean | null;
  balanceAmount?: string | number | null;
  balanceDueDate?: Date | string | null;
  totalPrice?: string | number | null;
  stripePaymentIntentId?: string | null;
  balancePaymentIntentId?: string | null;
  balanceChargeStatus?: string | null;
  balanceLinkToken?: string | null;
  balanceCheckoutSessionId?: string | null;
};

export type BalanceTrip = {
  id: string;
  title: string;
  currency?: string | null;
  status?: string | null;
  startDate?: Date | string | null;
};

type StripeIntent = {
  id: string;
  status: string;
  customer?: string | { id: string } | null;
  payment_method?: string | { id: string } | null;
};

type StripeSession = { id: string; url?: string | null; status?: string | null };

/** The few Stripe calls this module makes, so tests can stand in for Stripe. */
export interface StripeLike {
  paymentIntents: {
    retrieve(id: string): Promise<StripeIntent>;
    create(params: Record<string, unknown>, options?: { idempotencyKey?: string }): Promise<StripeIntent>;
    cancel(id: string): Promise<unknown>;
  };
  checkout: {
    sessions: {
      create(params: Record<string, unknown>, options?: { idempotencyKey?: string }): Promise<StripeSession>;
      retrieve(id: string): Promise<StripeSession>;
    };
  };
}

export interface TripBalanceStore {
  /** Take the booking's one automatic charge: true only for the run that got it. */
  claimCharge(bookingId: string, now: Date): Promise<boolean>;
  markCharge(bookingId: string, patch: { status: "processing" | "failed"; error?: string | null; paymentIntentId?: string | null }): Promise<void>;
  /** Record the balance as paid. False when it already was, or the booking is cancelled. */
  recordPaid(bookingId: string, paymentIntentId: string | null): Promise<boolean>;
  /** The booking's payment-link token, made once. */
  linkToken(bookingId: string): Promise<string>;
  setCheckoutSession(bookingId: string, sessionId: string): Promise<void>;
}

export interface TripBalanceMailer {
  send(input: { to: string; eventKey: string; email: BalanceEmail; ctaHref?: string | null; amountRow?: string | null }): Promise<void>;
}

export type TripBalanceContext = {
  stripe: StripeLike;
  store: TripBalanceStore;
  mailer: TripBalanceMailer;
  baseUrl: string;
  getUser(id: string): Promise<{ email?: string | null; firstName?: string | null } | undefined>;
};

const idOf = (value: string | { id: string } | null | undefined): string | null =>
  !value ? null : typeof value === "string" ? value : value.id || null;

export function newBalanceLinkToken(): string {
  return randomBytes(24).toString("hex");
}

/** The link in emails and on My Bookings. It never expires: it opens a fresh Checkout when needed. */
export function balancePayUrl(baseUrl: string, token: string): string {
  return `${baseUrl.replace(/\/$/, "")}/api/trip-balance/pay/${token}`;
}

/** The payment link for a booking, made once. */
export async function ensureBalancePaymentLink(booking: BalanceBooking, ctx: TripBalanceContext): Promise<string> {
  const token = booking.balanceLinkToken || await ctx.store.linkToken(booking.id);
  return balancePayUrl(ctx.baseUrl, token);
}

export type ChargeOutcome = "charged" | "processing" | "failed" | "skipped";

/**
 * Charge the balance to the card saved with the deposit, once. On any failure
 * (no saved card, declined, the bank wants the customer to confirm) the
 * participant is emailed a payment link instead.
 */
export async function chargeBalanceWithSavedCard(
  booking: BalanceBooking,
  trip: BalanceTrip,
  ctx: TripBalanceContext,
  now: Date = new Date(),
): Promise<ChargeOutcome> {
  if (!owesBalance(booking) || booking.balanceChargeStatus) return "skipped";
  if (trip.status === "cancelled") return "skipped";
  const amountCents = Math.round(Number(booking.balanceAmount) * 100);
  if (!(amountCents > 0)) return "skipped";
  if (!(await ctx.store.claimCharge(booking.id, now))) return "skipped";

  const fail = async (reason: string): Promise<ChargeOutcome> => {
    await failBalanceCharge(booking, trip, ctx, reason);
    return "failed";
  };

  let customer: string | null = null;
  let paymentMethod: string | null = null;
  if (booking.stripePaymentIntentId?.startsWith("pi_")) {
    try {
      const deposit = await ctx.stripe.paymentIntents.retrieve(booking.stripePaymentIntentId);
      customer = idOf(deposit.customer);
      paymentMethod = idOf(deposit.payment_method);
    } catch (error: any) {
      return fail(`Could not read the deposit payment: ${error?.message || error}`);
    }
  }
  if (!customer || !paymentMethod) return fail("no_saved_card");

  try {
    const intent = await ctx.stripe.paymentIntents.create({
      amount: amountCents,
      currency: String(trip.currency || "eur").toLowerCase(),
      customer,
      payment_method: paymentMethod,
      off_session: true,
      confirm: true,
      description: `Remaining balance: ${trip.title}`.slice(0, 300),
      metadata: {
        bookingId: booking.id,
        experienceId: booking.experienceId,
        userId: booking.userId || "",
        paymentType: "balance_payment",
        isBalancePayment: "true",
        source: "saved_card",
      },
    }, { idempotencyKey: `trip-balance-charge:${booking.id}` });

    if (intent.status === "succeeded") {
      const recorded = await ctx.store.recordPaid(booking.id, intent.id);
      if (!recorded) {
        console.error(`[CRITICAL] [Trip balance] Charged ${intent.id} for booking ${booking.id}, but its balance was already paid or it was cancelled meanwhile - check whether it needs refunding`);
      }
      return "charged";
    }
    if (intent.status === "processing") {
      // The webhook (payment_intent.succeeded / payment_failed) finishes it.
      await ctx.store.markCharge(booking.id, { status: "processing", paymentIntentId: intent.id });
      return "processing";
    }
    // requires_action and the like: off-session, nobody can confirm it.
    await ctx.stripe.paymentIntents.cancel(intent.id).catch(() => undefined);
    return fail(intent.status === "requires_action" ? "authentication_required" : `status_${intent.status}`);
  } catch (error: any) {
    const dangling = error?.payment_intent?.id || error?.raw?.payment_intent?.id;
    if (dangling) await ctx.stripe.paymentIntents.cancel(dangling).catch(() => undefined);
    return fail(error?.code || error?.decline_code || error?.message || "charge_failed");
  }
}

/**
 * The saved card did not pay: record it and email the payment link. Also used
 * by the webhook when a charge that was still processing fails later.
 */
export async function failBalanceCharge(booking: BalanceBooking, trip: BalanceTrip, ctx: TripBalanceContext, reason: string): Promise<void> {
  await ctx.store.markCharge(booking.id, { status: "failed", error: reason.slice(0, 500) });
  await sendChargeFailedEmail(booking, trip, ctx).catch((error) =>
    console.error(`[Trip balance] Charge failed for booking ${booking.id}, and the email with the link did not send:`, error?.message || error));
}

async function sendChargeFailedEmail(booking: BalanceBooking, trip: BalanceTrip, ctx: TripBalanceContext): Promise<void> {
  if (!booking.userId) return;
  const user = await ctx.getUser(booking.userId);
  if (!user?.email) return;
  const payUrl = await ensureBalancePaymentLink(booking, ctx);
  const email = balanceChargeFailedEmail({
    title: trip.title,
    firstName: user.firstName,
    amount: Number(booking.balanceAmount),
    currency: trip.currency,
  });
  await ctx.mailer.send({
    to: user.email,
    eventKey: `trip_balance_charge_failed:${booking.id}`,
    email,
    ctaHref: payUrl,
    amountRow: formatBalanceMoney(booking.balanceAmount, trip.currency),
  });
}

/**
 * The reminder due for one booking (14 or 3 days before), sent once per stage
 * through the email ledger. Returns the stage sent, or null.
 */
export async function sendBalanceReminder(
  booking: BalanceBooking,
  trip: BalanceTrip,
  ctx: TripBalanceContext,
  now: Date = new Date(),
): Promise<14 | 3 | null> {
  if (!owesBalance(booking) || trip.status === "cancelled" || !booking.userId) return null;
  const stage = balanceReminderStage(trip.startDate, now);
  if (!stage) return null;
  const user = await ctx.getUser(booking.userId);
  if (!user?.email) return null;

  const chargeFailed = booking.balanceChargeStatus === "failed";
  const payUrl = chargeFailed ? await ensureBalancePaymentLink(booking, ctx) : null;
  const email = balanceReminderEmail({
    stage,
    title: trip.title,
    firstName: user.firstName,
    amount: Number(booking.balanceAmount),
    currency: trip.currency,
    chargeDate: booking.balanceDueDate ?? null,
    chargeFailed,
    payUrl,
    now,
  });
  await ctx.mailer.send({
    to: user.email,
    eventKey: `trip_balance_reminder:${booking.id}:${stage}`,
    email,
    ctaHref: payUrl,
    amountRow: formatBalanceMoney(booking.balanceAmount, trip.currency),
  });
  return stage;
}

/**
 * Opening the payment link: a Stripe Checkout for exactly the balance, tied to
 * the booking by metadata so the webhook records it. One open session at a
 * time: an open one is reused, a new one is only made once the last expired.
 */
export async function openBalanceCheckout(
  booking: BalanceBooking | undefined,
  trip: BalanceTrip | undefined,
  ctx: TripBalanceContext,
): Promise<{ redirect: string } | { message: string; status: number }> {
  const bookingsPage = `${ctx.baseUrl.replace(/\/$/, "")}/my-bookings`;
  if (!booking || !trip) return { status: 404, message: "This payment link is not valid." };
  if (booking.balancePaid) return { redirect: `${bookingsPage}?balance=paid` };
  if (!owesBalance(booking) || trip.status === "cancelled") {
    return { status: 409, message: "There is nothing left to pay on this booking." };
  }
  if (booking.balanceChargeStatus === "processing") {
    return { status: 409, message: "Your card payment for this booking is still being processed. Check again tomorrow." };
  }

  if (booking.balanceCheckoutSessionId) {
    const previous = await ctx.stripe.checkout.sessions.retrieve(booking.balanceCheckoutSessionId).catch(() => null);
    // Paid a moment ago and the webhook has not landed yet: never a second session.
    if (previous?.status === "complete") return { redirect: `${bookingsPage}?balance=paid` };
    if (previous?.status === "open" && previous.url) return { redirect: previous.url };
  }

  const amountCents = Math.round(Number(booking.balanceAmount) * 100);
  let customer: string | null = null;
  if (booking.stripePaymentIntentId?.startsWith("pi_")) {
    const deposit = await ctx.stripe.paymentIntents.retrieve(booking.stripePaymentIntentId).catch(() => null);
    customer = idOf(deposit?.customer);
  }
  const metadata = {
    bookingId: booking.id,
    experienceId: booking.experienceId,
    userId: booking.userId || "",
    paymentType: "balance_payment",
    isBalancePayment: "true",
    source: "payment_link",
  };
  const session = await ctx.stripe.checkout.sessions.create({
    mode: "payment",
    line_items: [{
      quantity: 1,
      price_data: {
        currency: String(trip.currency || "eur").toLowerCase(),
        unit_amount: amountCents,
        product_data: { name: `Remaining balance: ${trip.title}`.slice(0, 250) },
      },
    }],
    ...(customer ? { customer } : {}),
    metadata: { ...metadata, type: "trip_balance" },
    payment_intent_data: { metadata },
    success_url: `${bookingsPage}?balance=paid`,
    cancel_url: bookingsPage,
  }, { idempotencyKey: `trip-balance-link:${booking.id}:${booking.balanceCheckoutSessionId || "first"}` });
  await ctx.store.setCheckoutSession(booking.id, session.id);
  if (!session.url) return { status: 502, message: "Stripe did not return a payment page. Please try again." };
  return { redirect: session.url };
}

/** One pass: reminders first (so a reminder never follows its own charge), then the charges that are due. */
export async function processTripBalances(
  rows: Array<{ booking: BalanceBooking; trip: BalanceTrip }>,
  ctx: TripBalanceContext,
  now: Date = new Date(),
): Promise<{ reminders: number; charged: number; failed: number }> {
  const result = { reminders: 0, charged: 0, failed: 0 };
  for (const { booking, trip } of rows) {
    try {
      if (await sendBalanceReminder(booking, trip, ctx, now)) result.reminders += 1;
    } catch (error: any) {
      console.error(`[Trip balance] Reminder for booking ${booking.id} failed:`, error?.message || error);
    }
  }
  for (const { booking, trip } of rows) {
    if (!balanceChargeDue(booking, trip.startDate, now)) continue;
    try {
      const outcome = await chargeBalanceWithSavedCard(booking, trip, ctx, now);
      if (outcome === "charged") result.charged += 1;
      if (outcome === "failed") result.failed += 1;
    } catch (error: any) {
      console.error(`[Trip balance] Charge for booking ${booking.id} failed:`, error?.message || error);
    }
  }
  return result;
}
