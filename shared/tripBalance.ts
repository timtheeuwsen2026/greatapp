/**
 * Deposit trips (Tim, 29 Nov): "keep the saved card for the deposit and final
 * payment. Add a payment-link fallback if the charge fails, and reminders at
 * 14 and 3 days before."
 *
 * The pure parts: which reminder is due, and what each email says. The
 * charging itself is in server/tripBalance.ts.
 */

import { DEFAULT_TIME_ZONE } from "./eventTime";

const DAY = 24 * 60 * 60 * 1000;

/** Reminders to pay the balance, in days before the trip starts. */
export const BALANCE_REMINDER_DAYS = [14, 3] as const;
export type BalanceReminderStage = (typeof BALANCE_REMINDER_DAYS)[number];

/** Statuses whose balance is still to be taken. */
export const BALANCE_OWING_STATUSES = ["deposit_paid", "confirmed"] as const;

export type BalanceBookingLike = {
  status?: string | null;
  cancelledAt?: unknown;
  isDepositOnly?: boolean | null;
  balancePaid?: boolean | null;
  balanceAmount?: string | number | null;
};

/** A deposit booking that still owes the rest of the price. */
export function owesBalance(booking: BalanceBookingLike | null | undefined): boolean {
  if (!booking || booking.cancelledAt) return false;
  if (!booking.isDepositOnly || booking.balancePaid) return false;
  if (!(BALANCE_OWING_STATUSES as readonly string[]).includes(String(booking.status ?? ""))) return false;
  return Number(booking.balanceAmount ?? 0) > 0;
}

/**
 * Which reminder is due now: 14 days before the trip, then 3. Null outside
 * those windows (more than 14 days away, or already started). Each stage is
 * sent once, by its own email key; a booking made 10 days out gets the
 * 14-day one at once, and one made 2 days out only the 3-day one.
 */
export function balanceReminderStage(tripStart: Date | string | null | undefined, now: Date = new Date()): BalanceReminderStage | null {
  if (!tripStart) return null;
  const start = new Date(tripStart);
  if (Number.isNaN(start.getTime())) return null;
  const left = start.getTime() - now.getTime();
  if (left <= 0) return null;
  if (left <= 3 * DAY) return 3;
  if (left <= 14 * DAY) return 14;
  return null;
}

/** Whether the automatic charge of the balance is due. */
export function balanceChargeDue(
  booking: BalanceBookingLike & { balanceDueDate?: Date | string | null; balanceChargeStatus?: string | null },
  tripStart: Date | string | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!owesBalance(booking)) return false;
  // Tried once, never twice: a failed charge falls back to the payment link.
  if (booking.balanceChargeStatus) return false;
  const start = tripStart ? new Date(tripStart) : null;
  if (start && !Number.isNaN(start.getTime()) && start.getTime() <= now.getTime()) return false;
  const due = booking.balanceDueDate ? new Date(booking.balanceDueDate) : start;
  if (!due || Number.isNaN(due.getTime())) return false;
  return due.getTime() <= now.getTime();
}

export function formatBalanceMoney(amount: number | string | null | undefined, currency?: string | null): string {
  const value = Number(amount ?? 0);
  const fixed = (Number.isFinite(value) ? value : 0).toFixed(2);
  const code = String(currency || "eur").toUpperCase();
  return code === "EUR" ? `€${fixed}` : `${fixed} ${code}`;
}

function formatDay(date: Date): string {
  return date.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: DEFAULT_TIME_ZONE });
}

export type BalanceEmail = { subject: string; bodyText: string; ctaLabel: string | null };

/** The reminder 14 or 3 days before: the amount, and when the card is charged or the link to pay. */
export function balanceReminderEmail(input: {
  stage: BalanceReminderStage;
  title: string;
  firstName?: string | null;
  amount: number | string;
  currency?: string | null;
  /** When the saved card is (or was due to be) charged. */
  chargeDate?: Date | string | null;
  /** The automatic charge was tried and failed. */
  chargeFailed: boolean;
  /** The payment link, when there is one. */
  payUrl?: string | null;
  now?: Date;
}): BalanceEmail {
  const money = formatBalanceMoney(input.amount, input.currency);
  const hello = `Hi ${input.firstName || "there"},`;
  const when = input.stage === 3 ? "in 3 days" : "in 2 weeks";
  const subject = input.chargeFailed
    ? `Action needed: pay the rest for ${input.title}`
    : `${input.title} is ${when}: your remaining ${money}`;
  if (input.chargeFailed) {
    return {
      subject,
      bodyText: `${hello}\n\n${input.title} starts ${when}. We tried to charge the remaining ${money} to the card you used for the deposit, but the payment did not go through.\n\nPlease pay the remaining ${money} with the link below to keep your place.`,
      ctaLabel: input.payUrl ? `Pay ${money}` : null,
    };
  }
  const now = input.now ?? new Date();
  const charge = input.chargeDate ? new Date(input.chargeDate) : null;
  const chargeLine = charge && !Number.isNaN(charge.getTime()) && charge.getTime() > now.getTime()
    ? `on ${formatDay(charge)}`
    : "today";
  return {
    subject,
    bodyText: `${hello}\n\n${input.title} starts ${when}. You paid a deposit; the remaining ${money} will be charged to the card you used for the deposit ${chargeLine}. You don't need to do anything.\n\nIf that payment does not go through, we will email you a link to pay.`,
    ctaLabel: null,
  };
}

/** Sent once, when the automatic charge fails. */
export function balanceChargeFailedEmail(input: {
  title: string;
  firstName?: string | null;
  amount: number | string;
  currency?: string | null;
}): BalanceEmail {
  const money = formatBalanceMoney(input.amount, input.currency);
  return {
    subject: `Your payment for ${input.title} did not go through`,
    bodyText: `Hi ${input.firstName || "there"},\n\nWe tried to charge the remaining ${money} for ${input.title} to the card you used for the deposit, but it did not go through. Your card may have expired, or your bank asked to confirm the payment.\n\nPlease pay the remaining ${money} with the link below. It stays valid until the trip.`,
    ctaLabel: `Pay ${money}`,
  };
}
