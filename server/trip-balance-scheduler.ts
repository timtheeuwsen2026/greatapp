/**
 * Deposit trips (Tim, 29 Nov): every hour, remind participants with an unpaid
 * balance (14 and 3 days before the trip), then charge the balances that are
 * due to the card saved with the deposit. See ./tripBalance for the rules.
 */

import cron from "node-cron";
import { and, eq, gt, gte, inArray, isNull, lte, not, or } from "drizzle-orm";
import { bookings, experiences } from "@shared/schema";
import { db } from "./db";
import { storage } from "./storage";
import { stripe } from "./stripeClient";
import { notificationService } from "./notifications";
import { getConfiguredPublicAppBaseUrl } from "./publicUrl";
import {
  failBalanceCharge,
  newBalanceLinkToken,
  processTripBalances,
  type BalanceBooking,
  type BalanceTrip,
  type StripeLike,
  type TripBalanceContext,
  type TripBalanceStore,
} from "./tripBalance";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Record a deposit booking's balance as paid: the same change the in-app
 * "pay balance" confirm makes. Only a booking whose balance is still unpaid
 * and that is not cancelled changes, so the webhook, the saved-card charge and
 * the confirm route can all report the same payment safely.
 */
export async function recordTripBalancePaid(bookingId: string, paymentIntentId: string | null): Promise<boolean> {
  const booking = await storage.getBooking(bookingId);
  if (!booking) return false;
  const experience = await storage.getExperience(booking.experienceId);
  const heldForGroup = !!(experience?.requireMinimumParticipants || experience?.escrowEnabled);
  const [row] = await db
    .update(bookings)
    .set({
      balancePaid: true,
      balanceAmount: "0.00",
      isDepositOnly: false,
      amount: String(booking.totalPrice ?? booking.amount),
      status: heldForGroup ? booking.status : "fully_paid",
      ...(paymentIntentId ? { balancePaymentIntentId: paymentIntentId } : {}),
      balanceChargeStatus: "succeeded",
      balanceChargeError: null,
    } as any)
    .where(and(
      eq(bookings.id, bookingId),
      or(eq(bookings.balancePaid, false), isNull(bookings.balancePaid)),
      isNull(bookings.cancelledAt),
      not(inArray(bookings.status, ["cancelled", "refunded"] as any)),
    ))
    .returning({ id: bookings.id });
  return !!row;
}

export const dbTripBalanceStore: TripBalanceStore = {
  async claimCharge(bookingId, now) {
    const [row] = await db
      .update(bookings)
      .set({ balanceChargeStatus: "processing", balanceChargeAttemptedAt: now } as any)
      .where(and(
        eq(bookings.id, bookingId),
        isNull((bookings as any).balanceChargeStatus),
        or(eq(bookings.balancePaid, false), isNull(bookings.balancePaid)),
        isNull(bookings.cancelledAt),
      ))
      .returning({ id: bookings.id });
    return !!row;
  },
  async markCharge(bookingId, patch) {
    await db
      .update(bookings)
      .set({
        balanceChargeStatus: patch.status,
        balanceChargeError: patch.error ?? null,
        ...(patch.paymentIntentId ? { balancePaymentIntentId: patch.paymentIntentId } : {}),
      } as any)
      .where(eq(bookings.id, bookingId));
  },
  recordPaid: recordTripBalancePaid,
  async linkToken(bookingId) {
    const [current] = await db
      .select({ token: (bookings as any).balanceLinkToken })
      .from(bookings)
      .where(eq(bookings.id, bookingId));
    if (current?.token) return current.token as string;
    // Only set when still empty, so two runs agree on one token.
    await db
      .update(bookings)
      .set({ balanceLinkToken: newBalanceLinkToken() } as any)
      .where(and(eq(bookings.id, bookingId), isNull((bookings as any).balanceLinkToken)));
    const [after] = await db
      .select({ token: (bookings as any).balanceLinkToken })
      .from(bookings)
      .where(eq(bookings.id, bookingId));
    return after.token as string;
  },
  async setCheckoutSession(bookingId, sessionId) {
    await db
      .update(bookings)
      .set({ balanceCheckoutSessionId: sessionId } as any)
      .where(eq(bookings.id, bookingId));
  },
};

export function tripBalanceContext(baseUrl: string = getConfiguredPublicAppBaseUrl()): TripBalanceContext {
  return {
    stripe: stripe as unknown as StripeLike,
    store: dbTripBalanceStore,
    baseUrl,
    getUser: (id) => storage.getUser(id),
    mailer: {
      async send({ to, eventKey, email, ctaHref, amountRow }) {
        await notificationService.sendTripBalanceEmail({
          to,
          eventKey,
          subject: email.subject,
          bodyText: email.bodyText,
          cta: email.ctaLabel && ctaHref ? { label: email.ctaLabel, href: ctaHref } : null,
          amountRow,
        });
      },
    },
  };
}

/**
 * Only bookings made from this moment on are charged or mailed. Bookings made
 * before had no saved card, and their buyers never agreed to an automatic
 * charge, so the first run after a deploy must not mail or charge all of them
 * at once. Set TRIP_BALANCE_FROM (an ISO date) to move it.
 */
export const TRIP_BALANCE_FROM = (() => {
  const configured = process.env.TRIP_BALANCE_FROM ? new Date(process.env.TRIP_BALANCE_FROM) : null;
  return configured && !Number.isNaN(configured.getTime()) ? configured : new Date("2026-11-30T00:00:00Z");
})();

/** Deposit bookings with a balance still owed on trips starting in the next 14 days, or already due. */
async function loadOwingBalances(now: Date): Promise<Array<{ booking: BalanceBooking; trip: BalanceTrip }>> {
  const rows = await db
    .select({ booking: bookings, trip: experiences })
    .from(bookings)
    .innerJoin(experiences, eq(bookings.experienceId, experiences.id))
    .where(and(
      eq(bookings.isDepositOnly, true),
      or(eq(bookings.balancePaid, false), isNull(bookings.balancePaid)),
      inArray(bookings.status, ["deposit_paid", "confirmed"] as any),
      isNull(bookings.cancelledAt),
      gte(bookings.createdAt, TRIP_BALANCE_FROM),
      not(eq(experiences.status, "cancelled" as any)),
      gt(experiences.startDate, now),
      or(
        lte(experiences.startDate, new Date(now.getTime() + 14 * DAY_MS + 60 * 60 * 1000)),
        lte(bookings.balanceDueDate, now),
      ),
    ));
  return rows.map(({ booking, trip }: any) => ({
    booking: booking as BalanceBooking,
    trip: { id: trip.id, title: trip.title, currency: trip.currency, status: trip.status, startDate: trip.startDate },
  }));
}

/**
 * The buyer's Stripe customer, made once and kept on the account. A deposit is
 * paid with this customer and setup_future_usage, which is what lets the
 * balance be charged to the same card later without the buyer present.
 * Null when there is no account to attach it to (the deposit still goes
 * through; the balance then falls back to the payment link).
 */
export async function getOrCreateStripeCustomer(userId: string | null | undefined): Promise<string | null> {
  if (!userId) return null;
  const user = await storage.getUser(userId);
  if (!user) return null;
  if (user.stripeCustomerId) {
    // A customer from another Stripe account or mode (test vs live) is unusable.
    const existing: any = await stripe.customers.retrieve(user.stripeCustomerId).catch(() => null);
    if (existing && !existing.deleted) return existing.id;
  }
  const customer = await stripe.customers.create({
    email: user.email || undefined,
    name: [user.firstName, user.lastName].filter(Boolean).join(" ") || undefined,
    metadata: { userId },
  }, { idempotencyKey: `customer-for-user:${userId}:${user.stripeCustomerId || "first"}` });
  await storage.updateUserStripeInfo(userId, customer.id);
  return customer.id;
}

/** Webhook: a saved-card balance charge that was still processing has failed. */
export async function handleSavedCardBalanceFailed(bookingId: string, reason: string): Promise<void> {
  const booking = await storage.getBooking(bookingId);
  if (!booking || booking.balancePaid) return;
  const trip = await storage.getExperience(booking.experienceId);
  if (!trip) return;
  await failBalanceCharge(
    booking as unknown as BalanceBooking,
    { id: trip.id, title: trip.title, currency: trip.currency, status: trip.status, startDate: trip.startDate },
    tripBalanceContext(),
    reason,
  );
}

export async function runTripBalancePass(now: Date = new Date()) {
  const rows = await loadOwingBalances(now);
  if (!rows.length) return { reminders: 0, charged: 0, failed: 0 };
  const result = await processTripBalances(rows, tripBalanceContext(), now);
  console.log(`[Trip balance] ${rows.length} owing: ${result.reminders} reminder(s), ${result.charged} charged, ${result.failed} failed (link sent)`);
  return result;
}

export function startTripBalanceScheduler() {
  cron.schedule("20 * * * *", () => {
    runTripBalancePass().catch((error) => console.error("[Trip balance] Pass failed:", error?.message || error));
  });
  setImmediate(() => {
    runTripBalancePass().catch((error) => console.error("[Trip balance] Startup pass failed:", error?.message || error));
  });
  console.log("[Trip balance] Started - reminders and saved-card charges every hour");
}
