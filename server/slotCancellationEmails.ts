import { eq } from "drizzle-orm";
import { db } from "./db";
import { experiences, users, venueOpenSlots, venueSlotEvents, venues } from "@shared/schema";
import { formatSlotDay, slotTimes } from "@shared/venueOpenSlots";
import { formatCancellationAmount } from "@shared/bookingCancellation";
import { slotBookingMoney, type SlotBookingLike } from "@shared/slotPayout";
import { getConfiguredPublicAppBaseUrl } from "./publicUrl";
import { renderBaseEmail, sendEmailOnce, type EmailSendResult } from "./notifications";
import { storage } from "./storage";

/**
 * The emails and bell notices of cancelled venue slot bookings (Tim, 122.4).
 *
 * Two moments:
 *   - a participant cancels their own booking: they get a receipt that says
 *     plainly whether they get money back under the slot's refund policy, and
 *     the venue is told who cancelled, the date and time, and whether the
 *     money was refunded or stays paid to them;
 *   - the venue cancels a date: everyone on it is told it was cancelled by the
 *     venue and refunded in full, and the venue gets a confirmation.
 *
 * Until the venue's own booking system is connected, the venue keeps Great's
 * bookings in its schedule by hand, so these emails must say who and when.
 */

const APP_BASE_URL = getConfiguredPublicAppBaseUrl();

export type SlotWhen = {
  slotId: string;
  title: string;
  day: string;
  startTime: string;
  endTime: string;
  /** "Thu 24 Dec, 18:00 to 19:00" */
  when: string;
  venueId: string;
  venueName: string;
  venueOwnerId: string | null;
  venueEmail: string | null;
  venueFirstName: string | null;
};

/** "Thu 24 Dec, 18:00 to 19:00". */
export function slotWhenLine(day: string, start: string, end?: string | null): string {
  return `${formatSlotDay(day)}, ${start}${end ? ` to ${end}` : ""}`;
}

/**
 * Where the venue's emails go: the venue's contact email when it has one,
 * else the email of the account that owns the venue.
 */
async function venueRecipient(venue: { contactEmail?: string | null; createdBy?: string | null }): Promise<{ email: string | null; firstName: string | null }> {
  const owner = venue.createdBy ? await storage.getUser(venue.createdBy) : undefined;
  const email = String(venue.contactEmail || "").trim() || owner?.email || null;
  return { email, firstName: owner?.firstName ?? null };
}

/** The slot, date, time and venue behind a slot's hidden event, or null for any other event. */
export async function slotWhenForExperience(experienceId: string): Promise<SlotWhen | null> {
  const [row] = await db
    .select({ link: venueSlotEvents, slot: venueOpenSlots, venue: venues, eventEnd: experiences.endTime })
    .from(venueSlotEvents)
    .innerJoin(venueOpenSlots, eq(venueSlotEvents.slotId, venueOpenSlots.id))
    .innerJoin(venues, eq(venueOpenSlots.venueId, venues.id))
    .leftJoin(experiences, eq(experiences.id, venueSlotEvents.experienceId))
    .where(eq(venueSlotEvents.experienceId, experienceId))
    .limit(1);
  if (!row) return null;
  const day = String(row.link.day).slice(0, 10);
  // The hidden event keeps the time's own end in step with its date
  // (syncSlotEvent), so a date moved with "Edit this date" ends when it now
  // ends; the series' times are only the fallback.
  const time = slotTimes(row.slot).find((entry) => entry.start === row.link.startTime);
  const endTime = row.eventEnd || time?.end || row.slot.endTime;
  const recipient = await venueRecipient(row.venue);
  return {
    slotId: row.slot.id,
    title: row.slot.title,
    day,
    startTime: row.link.startTime,
    endTime,
    when: slotWhenLine(day, row.link.startTime, endTime),
    venueId: row.venue.id,
    venueName: row.venue.name,
    venueOwnerId: row.venue.createdBy,
    venueEmail: recipient.email,
    venueFirstName: recipient.firstName,
  };
}

/** The venue of a slot, for emails about a whole date. */
export async function slotVenueContact(slotId: string) {
  const [row] = await db
    .select({ slot: venueOpenSlots, venue: venues })
    .from(venueOpenSlots)
    .innerJoin(venues, eq(venueOpenSlots.venueId, venues.id))
    .where(eq(venueOpenSlots.id, slotId))
    .limit(1);
  if (!row) return null;
  const recipient = await venueRecipient(row.venue);
  return { slot: row.slot, venue: row.venue, email: recipient.email, firstName: recipient.firstName };
}

function personName(user: { firstName?: string | null; lastName?: string | null } | undefined | null): string {
  const name = [user?.firstName, user?.lastName].filter(Boolean).join(" ").trim();
  return name || "A participant";
}

// ── A participant cancels ──────────────────────────────────────────────────

export type ParticipantCancelOutcome = "cancelled" | "hold_released" | "refunded" | "no_refund";

/** The participant's receipt. Same key as every booking-cancelled receipt: one per booking. */
export async function sendSlotParticipantCancelledEmail(opts: {
  to: string;
  firstName?: string | null;
  slot: SlotWhen;
  outcome: ParticipantCancelOutcome;
  amountLabel: string;
  amountKeptLabel?: string | null;
  policyText: string;
  amountOutstandingLabel?: string | null;
  notice?: string | null;
  bookingId: string;
}): Promise<EmailSendResult> {
  const moneyLine = opts.outcome === "refunded"
    ? `You cancelled in time, so we've refunded ${opts.amountLabel} to the card you paid with. Refunds usually take 5-10 business days to show on your statement.`
    : opts.outcome === "hold_released"
      ? `The ${opts.amountLabel} hold on your card has been released, so you will not be charged.`
      : opts.outcome === "no_refund"
        ? `Under the venue's refund policy you don't get your money back${opts.amountKeptLabel ? ` (${opts.amountKeptLabel})` : ""}. ${opts.policyText}`
        : "Nothing was charged for this booking, so there is nothing to refund.";
  const outstandingLine = opts.amountOutstandingLabel
    ? ` We couldn't return the remaining ${opts.amountOutstandingLabel} automatically. It has been flagged to our team, who will return it to you.`
    : "";
  const noticeLine = opts.notice ? ` ${opts.notice}` : "";
  const bodyText = `Hi ${opts.firstName || "there"}, your booking for ${opts.slot.title} at ${opts.slot.venueName} on ${opts.slot.when} is cancelled. Your spot is free for someone else. ${moneyLine}${outstandingLine}${noticeLine}`;
  const receiptRows = [
    { label: "When", value: opts.slot.when },
    { label: "Where", value: opts.slot.venueName },
    ...(opts.outcome === "refunded" ? [{ label: "Refunded", value: opts.amountLabel }] : []),
    ...(opts.outcome === "hold_released" ? [{ label: "Hold released", value: opts.amountLabel }] : []),
    ...(opts.outcome === "no_refund" ? [{ label: "Refund", value: "None (refund policy)" }] : []),
  ];
  const email = renderBaseEmail({
    to: opts.to,
    bodyText,
    receiptRows,
    cta: { label: "View My Bookings", href: `${APP_BASE_URL}/my-bookings` },
    preheader: `Your booking for ${opts.slot.title} on ${opts.slot.when} is cancelled.`,
    growthFooterContext: "none",
  });
  return sendEmailOnce({
    eventKey: `booking_cancelled:${opts.bookingId}`,
    emailType: "booking_cancelled",
    to: opts.to,
    subject: `Your booking for ${opts.slot.title} on ${opts.slot.when} is cancelled`,
    text: email.text,
    html: email.html,
  });
}

/** Tells the venue who cancelled, the date and time, and what happened to the money. */
export async function sendSlotVenueParticipantCancelledEmail(opts: {
  slot: SlotWhen;
  participantName: string;
  participantEmail?: string | null;
  people: number;
  outcome: ParticipantCancelOutcome;
  amountLabel: string;
  amountKeptLabel?: string | null;
  bookingId: string;
}): Promise<EmailSendResult | null> {
  if (!opts.slot.venueEmail) return null;
  const peopleLabel = opts.people === 1 ? "1 person" : `${opts.people} people`;
  const moneyLine = opts.outcome === "refunded"
    ? `They cancelled within your free cancellation time, so they were refunded ${opts.amountLabel}. You are not paid for this booking.`
    : opts.outcome === "no_refund"
      ? `Under your refund policy they get no refund, so you are still paid${opts.amountKeptLabel ? ` ${opts.amountKeptLabel}` : ""} for this booking.`
      : opts.outcome === "hold_released"
        ? "Their card was only held, not charged, so nothing is paid out for this booking."
        : "Nothing was paid for this booking.";
  const contact = opts.participantEmail ? ` (${opts.participantEmail})` : "";
  const bodyText = `Hi ${opts.slot.venueFirstName || "there"}, ${opts.participantName}${contact} cancelled their booking for ${opts.slot.title} on ${opts.slot.when} (${peopleLabel}). The spot is free again and can be booked by someone else. ${moneyLine} If you added this booking to your own schedule, please take it out.`;
  const email = renderBaseEmail({
    to: opts.slot.venueEmail,
    bodyText,
    receiptRows: [
      { label: "Who", value: `${opts.participantName}${contact}` },
      { label: "When", value: opts.slot.when },
      { label: "People", value: String(opts.people) },
      {
        label: "Refund",
        value: opts.outcome === "refunded"
          ? `Yes, ${opts.amountLabel}`
          : opts.outcome === "no_refund" ? "No (you are still paid)" : "Nothing was charged",
      },
    ],
    cta: { label: "Open your schedule", href: `${APP_BASE_URL}/venue-dashboard?tab=schedule` },
    preheader: `${opts.participantName} cancelled ${opts.slot.title} on ${opts.slot.when}.`,
    growthFooterContext: "none",
  });
  return sendEmailOnce({
    eventKey: `slot_booking_cancelled_venue:${opts.bookingId}`,
    emailType: "slot_booking_cancelled_venue",
    to: opts.slot.venueEmail,
    subject: `${opts.participantName} cancelled: ${opts.slot.title}, ${opts.slot.when}`,
    text: email.text,
    html: email.html,
  });
}

/**
 * What the venue is still paid for a booking cancelled without a refund: the
 * great price less Great's fee, as the payout pays it. Null when nothing is
 * paid out for it (a test booking).
 */
export function venueKeptLabel(booking: SlotBookingLike, currency?: string | null): string | null {
  const money = slotBookingMoney({ ...booking, cancelledAt: booking.cancelledAt ?? new Date(), keepPaymentOnCancel: true });
  return money.counts ? formatCancellationAmount(money.venueAmount, currency || "eur") : null;
}

/**
 * Everything said after a participant cancelled a slot booking: their
 * receipt, the venue's email and a bell notice for the venue. Never throws.
 */
export async function notifySlotParticipantCancelled(opts: {
  booking: { id: string; userId: string; experienceId: string; ticketQuantity?: number | null } & SlotBookingLike;
  outcome: ParticipantCancelOutcome;
  amountLabel: string;
  amountKeptLabel?: string | null;
  currency?: string | null;
  policyText: string;
  amountOutstandingLabel?: string | null;
  notice?: string | null;
}): Promise<void> {
  try {
    const slot = await slotWhenForExperience(opts.booking.experienceId);
    if (!slot) return;
    const participant = await storage.getUser(opts.booking.userId);
    const name = personName(participant);
    const people = Math.max(1, Number(opts.booking.ticketQuantity) || 1);
    const results = await Promise.allSettled([
      participant?.email
        ? sendSlotParticipantCancelledEmail({
            to: participant.email,
            firstName: participant.firstName,
            slot,
            outcome: opts.outcome,
            amountLabel: opts.amountLabel,
            amountKeptLabel: opts.amountKeptLabel,
            policyText: opts.policyText,
            amountOutstandingLabel: opts.amountOutstandingLabel,
            notice: opts.notice,
            bookingId: opts.booking.id,
          })
        : Promise.resolve(null),
      sendSlotVenueParticipantCancelledEmail({
        slot,
        participantName: name,
        participantEmail: participant?.email ?? null,
        people,
        outcome: opts.outcome,
        amountLabel: opts.amountLabel,
        // The venue is paid the great price less Great's fee (122.8), not
        // what the participant paid.
        amountKeptLabel: venueKeptLabel(opts.booking, opts.currency),
        bookingId: opts.booking.id,
      }),
      slot.venueOwnerId
        ? storage.addUserNotice({
            userId: slot.venueOwnerId,
            noticeKey: `slot-booking-cancelled:${opts.booking.id}:venue`,
            kind: "slot_booking",
            title: `Cancelled: ${slot.title}`,
            body: `${name} cancelled ${people === 1 ? "1 spot" : `${people} spots`} on ${slot.when}. ${opts.outcome === "refunded" ? "Refunded under your policy." : opts.outcome === "no_refund" ? "No refund: you are still paid." : "Nothing was charged."}`,
            link: "/venue-dashboard?tab=schedule",
          })
        : Promise.resolve(),
    ]);
    results.forEach((result) => {
      if (result.status === "rejected") console.error(`[Slot cancel] Notice for ${opts.booking.id} failed:`, result.reason);
    });
  } catch (error: any) {
    console.error(`[Slot cancel] Notices for ${opts.booking.id} failed:`, error?.message || error);
  }
}

// ── The venue cancels a date ───────────────────────────────────────────────

/** Each person on a date the venue cancelled: cancelled by the venue, refunded in full. */
export async function sendSlotDateCancelledParticipantEmail(opts: {
  to: string;
  firstName?: string | null;
  title: string;
  venueName: string;
  when: string;
  outcome: "refunded" | "hold_released" | "cancelled";
  amountLabel: string;
  reason?: string | null;
  bookingKey: string;
}): Promise<EmailSendResult> {
  const moneyLine = opts.outcome === "refunded"
    ? `You get a full refund of ${opts.amountLabel}, whatever the refund policy. It goes back to the card you paid with and usually takes 5-10 business days to show on your statement.`
    : opts.outcome === "hold_released"
      ? `The ${opts.amountLabel} hold on your card has been released, so you will not be charged.`
      : "Nothing was charged for this booking.";
  const reasonLine = opts.reason ? ` The venue said: "${opts.reason}"` : "";
  const bodyText = `Hi ${opts.firstName || "there"}, ${opts.venueName} cancelled ${opts.title} on ${opts.when}, so your booking is cancelled.${reasonLine} ${moneyLine} We're sorry. You can book another date in Events.`;
  const email = renderBaseEmail({
    to: opts.to,
    bodyText,
    receiptRows: [
      { label: "When", value: opts.when },
      { label: "Where", value: opts.venueName },
      ...(opts.outcome === "refunded" ? [{ label: "Refunded", value: opts.amountLabel }] : []),
      ...(opts.outcome === "hold_released" ? [{ label: "Hold released", value: opts.amountLabel }] : []),
    ],
    cta: { label: "View My Bookings", href: `${APP_BASE_URL}/my-bookings` },
    preheader: `${opts.venueName} cancelled ${opts.title} on ${opts.when}.`,
    growthFooterContext: "none",
  });
  return sendEmailOnce({
    eventKey: `slot_date_cancelled:${opts.bookingKey}`,
    emailType: "slot_date_cancelled",
    to: opts.to,
    subject: `Cancelled by the venue: ${opts.title}, ${opts.when}`,
    text: email.text,
    html: email.html,
  });
}

/** The venue's confirmation of a date it cancelled. */
export async function sendSlotDateCancelledVenueEmail(opts: {
  to: string;
  firstName?: string | null;
  title: string;
  when: string;
  people: Array<{ name: string; people: number; outcome: string }>;
  /** People who had cancelled without a refund: they get their money back too. */
  kept?: Array<{ name: string; people: number }>;
  failed: number;
  why: "venue" | "withdrawn" | "blocked";
  key: string;
}): Promise<EmailSendResult> {
  const lead = opts.why === "withdrawn"
    ? `you took down ${opts.title}, so its date ${opts.when} is cancelled.`
    : opts.why === "blocked"
      ? `you blocked the day, so ${opts.title} on ${opts.when} is cancelled.`
      : `you cancelled ${opts.title} on ${opts.when}.`;
  const count = opts.people.reduce((sum, entry) => sum + entry.people, 0);
  const kept = opts.kept ?? [];
  const keptCount = kept.reduce((sum, entry) => sum + entry.people, 0);
  const keptLine = keptCount
    ? ` ${keptCount === 1 ? "1 person" : `${keptCount} people`} who cancelled earlier without a refund ${keptCount === 1 ? "gets" : "get"} their money back too: ${kept.map((entry) => entry.name).join(", ")}.`
    : "";
  const peopleLine = opts.people.length
    ? ` Everyone booked (${count === 1 ? "1 person" : `${count} people`}) is refunded in full and has been told: ${opts.people.map((entry) => entry.name).join(", ")}.${keptLine} If you added them to your own schedule, please take them out.`
    : keptCount
      ? ` Nobody was booked any more.${keptLine}`
      : " Nobody had booked it.";
  const refundedCount = count + keptCount;
  const failedLine = opts.failed
    ? ` ${opts.failed === 1 ? "One refund" : `${opts.failed} refunds`} could not go through yet. Our team has been told and will finish it.`
    : "";
  const email = renderBaseEmail({
    to: opts.to,
    bodyText: `Hi ${opts.firstName || "there"}, ${lead}${peopleLine}${failedLine} Nothing is paid out to you for this date.`,
    receiptRows: [
      { label: "Cancelled", value: `${opts.title}, ${opts.when}` },
      { label: "Refunded", value: refundedCount === 1 ? "1 person" : `${refundedCount} people` },
    ],
    cta: { label: "Open your schedule", href: `${APP_BASE_URL}/venue-dashboard?tab=schedule` },
    preheader: `${opts.title} on ${opts.when} is cancelled.`,
    growthFooterContext: "none",
  });
  return sendEmailOnce({
    eventKey: `slot_date_cancelled_venue:${opts.key}`,
    emailType: "slot_date_cancelled_venue",
    to: opts.to,
    subject: `Cancelled: ${opts.title}, ${opts.when}`,
    text: email.text,
    html: email.html,
  });
}

export async function userContact(userId: string | null | undefined) {
  if (!userId) return null;
  const [user] = await db
    .select({ id: users.id, email: users.email, firstName: users.firstName, lastName: users.lastName })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return user ? { ...user, name: personName(user) } : null;
}
