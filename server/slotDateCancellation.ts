import type { Express } from "express";
import { and, eq, gte, inArray, isNull, lte } from "drizzle-orm";
import { z } from "zod";
import { db } from "./db";
import {
  bookings,
  experiences,
  users,
  venueOpenSlotDates,
  venueOpenSlots,
  venueSlotBookings,
  venueSlotEvents,
  venues,
} from "@shared/schema";
import { countsTowardsGroup } from "@shared/groupCount";
import { formatCancellationAmount } from "@shared/bookingCancellation";
import { formatSlotDay, slotDateTimes, slotOccurrences, slotStartsAt, slotTimes } from "@shared/venueOpenSlots";
import { slotSchedulePath } from "@shared/slotBookingNotes";
import { isAuthenticated } from "./supabaseAuth";
import { storage } from "./storage";
import { cancelEventAndRefund } from "./eventCancellation";
import { cityNow } from "./slotBookings";
import { retireSlotEvent } from "./slotEventRetire";
import {
  sendSlotDateCancelledParticipantEmail,
  sendSlotDateCancelledVenueEmail,
  slotVenueContact,
  slotWhenLine,
} from "./slotCancellationEmails";

/**
 * The venue cancels one date of a slot (Tim, 122.4): "If the venue cancels,
 * everyone gets a refund automatically, whatever the policy."
 *
 * The date is written to venue_open_slot_dates as cancelled (listings hide it
 * through the series' date helper), and every booking on every time of that
 * date is cancelled and refunded in full: each paid time is a hidden event,
 * which is cancelled through cancelEventAndRefund, so its buyers are refunded
 * (card holds released), its payout is stopped and nothing is paid out for it.
 * Free bookings on the date are cancelled. Everyone is told by email and with
 * a bell notice, and the venue gets a confirmation.
 *
 * The same is used when the venue takes a slot down or blocks a whole day
 * while people are booked on it (withdrawSlotGuard, blockDaysGuard): the
 * venue is shown who is booked and, once it confirms, those dates are
 * cancelled exactly the same way. No paid booking is ever left on a slot that
 * was taken down or a day that was closed.
 */

export type DateCancelWhy = "venue" | "withdrawn" | "blocked";

export type SlotDatePerson = {
  /** The event booking of a paid time; null for a free booking. */
  bookingId: string | null;
  /** The row in venue_slot_bookings of a free booking. */
  slotBookingId: string | null;
  experienceId: string | null;
  userId: string;
  name: string;
  email: string | null;
  people: number;
  startTime: string;
  /** Money was paid or is held on the card. */
  paid: boolean;
  amount: number;
  /** booked: holds a spot. kept: cancelled earlier without a refund, money still held for the venue. */
  status: "booked" | "kept";
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function nameOf(user: { firstName?: string | null; lastName?: string | null } | null | undefined): string {
  const name = [user?.firstName, user?.lastName].filter(Boolean).join(" ").trim();
  return name || "A participant";
}

function keptPayment(row: { keepPaymentOnCancel?: boolean | null; depositStatus?: string | null }): boolean {
  return !!row.keepPaymentOnCancel && row.depositStatus !== "refunded";
}

/** Names and emails of some accounts, by id. */
async function contactsOf(userIds: string[]) {
  const ids = Array.from(new Set(userIds.filter(Boolean)));
  if (!ids.length) return new Map<string, { name: string; email: string | null }>();
  const rows = await db
    .select({ id: users.id, firstName: users.firstName, lastName: users.lastName, email: users.email })
    .from(users)
    .where(inArray(users.id, ids));
  return new Map(rows.map((row) => [row.id, { name: nameOf(row), email: row.email ?? null }]));
}

/** Everyone booked on one date of a slot: paid times (hidden events) and free bookings. */
export async function slotDatePeople(slotId: string, day: string): Promise<SlotDatePerson[]> {
  const links = await db
    .select({ experienceId: venueSlotEvents.experienceId, startTime: venueSlotEvents.startTime })
    .from(venueSlotEvents)
    .where(and(eq(venueSlotEvents.slotId, slotId), eq(venueSlotEvents.day, day)));
  const startOf = new Map(links.map((link) => [link.experienceId, link.startTime]));
  const paidRows = links.length
    ? (await db.select().from(bookings).where(inArray(bookings.experienceId, links.map((link) => link.experienceId))))
      .filter((booking) => countsTowardsGroup(booking) || keptPayment(booking))
    : [];
  const freeRows = await db
    .select()
    .from(venueSlotBookings)
    .where(and(
      eq(venueSlotBookings.slotId, slotId),
      eq(venueSlotBookings.day, day),
      eq(venueSlotBookings.status, "confirmed"),
      isNull(venueSlotBookings.bookingId),
    ));
  const contacts = await contactsOf([...paidRows.map((row) => row.userId), ...freeRows.map((row) => row.userId)]);
  const paid: SlotDatePerson[] = paidRows.map((booking) => ({
    bookingId: booking.id,
    slotBookingId: null,
    experienceId: booking.experienceId,
    userId: booking.userId,
    name: contacts.get(booking.userId)?.name ?? "A participant",
    email: contacts.get(booking.userId)?.email ?? null,
    people: Math.max(1, Number(booking.ticketQuantity) || 1),
    startTime: startOf.get(booking.experienceId) ?? "",
    paid: Number(booking.amount) > 0,
    amount: Number(booking.amount) || 0,
    status: countsTowardsGroup(booking) ? "booked" : "kept",
  }));
  const free: SlotDatePerson[] = freeRows.map((row) => ({
    bookingId: null,
    slotBookingId: row.id,
    experienceId: null,
    userId: row.userId,
    name: contacts.get(row.userId)?.name ?? "A participant",
    email: contacts.get(row.userId)?.email ?? null,
    people: Math.max(1, Number(row.people) || 1),
    startTime: row.startTime,
    paid: false,
    amount: 0,
    status: "booked",
  }));
  return [...paid, ...free].sort((a, b) => a.startTime.localeCompare(b.startTime) || a.name.localeCompare(b.name));
}

/** The cancelled-date row of a slot, or null. */
export async function slotDateRow(slotId: string, day: string) {
  const [row] = await db
    .select()
    .from(venueOpenSlotDates)
    .where(and(eq(venueOpenSlotDates.slotId, slotId), eq(venueOpenSlotDates.day, day)))
    .limit(1);
  return row ?? null;
}

/** Was this date of the slot cancelled by the venue? */
export async function isSlotDateCancelled(slotId: string, day: string): Promise<boolean> {
  return (await slotDateRow(slotId, day))?.status === "cancelled";
}

/** Has this time of the slot started? */
function hasStarted(day: string, startTime: string, now: Date): boolean {
  return /^\d{2}:\d{2}$/.test(startTime) && slotStartsAt(day, startTime).getTime() <= now.getTime();
}

/**
 * Has every time of this date started? Then the date can't be cancelled any
 * more: the class happened (or is happening), and its participants and
 * no-shows are paid for. The times are the date's own (Edit this date), and
 * any time someone is booked on.
 */
export function slotDateStarted(
  slot: { startTime: string; endTime: string; slotMinutes?: number | null },
  row: { startTime?: string | null; endTime?: string | null } | null | undefined,
  day: string,
  bookedStarts: string[],
  now: Date = new Date(),
): boolean {
  const times = slotTimes({ ...slot, ...slotDateTimes(slot, row) }).map((time) => time.start);
  const starts = Array.from(new Set([...times, ...bookedStarts.filter(Boolean)]));
  return starts.length > 0 && starts.every((start) => hasStarted(day, start, now));
}

export type CancelSlotDateResult = {
  ok: true;
  day: string;
  refunded: number;
  freeCancelled: number;
  failed: Array<{ bookingId: string; message: string }>;
  people: SlotDatePerson[];
};

/**
 * Cancel one date of a slot and refund everyone on it. Safe to run again: a
 * refund that failed is tried again, and nobody is told twice.
 *
 * `onlyNotStarted`: leave the times of today that already began (a slot taken
 * down in the evening must not refund this morning's class).
 */
export async function cancelSlotDate(input: {
  slotId: string;
  day: string;
  actorId: string | null;
  reason?: string | null;
  why: DateCancelWhy;
  onlyNotStarted?: boolean;
  now?: Date;
}): Promise<CancelSlotDateResult> {
  const now = input.now ?? new Date();
  const reason = String(input.reason || "").trim().slice(0, 500) || null;
  const contact = await slotVenueContact(input.slotId);
  if (!contact) throw new Error("Slot not found");
  const { slot, venue } = contact;

  // Under the slot's lock, the same one a first paid booking takes to make its
  // time's event (ensureSlotEvent): a booking either made its event before
  // this, and is cancelled below, or finds the date cancelled and stops.
  // The date's own times, when the venue changed them, are kept on its row.
  const dateTimes = await db.transaction(async (tx) => {
    await tx.select({ id: venueOpenSlots.id }).from(venueOpenSlots).where(eq(venueOpenSlots.id, slot.id)).for("update");
    const [existing] = await tx
      .select()
      .from(venueOpenSlotDates)
      .where(and(eq(venueOpenSlotDates.slotId, slot.id), eq(venueOpenSlotDates.day, input.day)))
      .limit(1);
    if (existing) {
      await tx
        .update(venueOpenSlotDates)
        .set({
          status: "cancelled",
          cancelledAt: existing.status === "cancelled" && existing.cancelledAt ? existing.cancelledAt : now,
          cancelledBy: existing.status === "cancelled" && existing.cancelledBy ? existing.cancelledBy : input.actorId,
          reason: reason ?? existing.reason,
          updatedAt: now,
        })
        .where(eq(venueOpenSlotDates.id, existing.id));
    } else {
      await tx.insert(venueOpenSlotDates).values({
        slotId: slot.id,
        day: input.day,
        status: "cancelled",
        reason,
        cancelledAt: now,
        cancelledBy: input.actorId,
      });
    }
    return slotDateTimes(slot, existing);
  });

  const inScope = (startTime: string) => !input.onlyNotStarted || !hasStarted(input.day, startTime, now);
  const people = (await slotDatePeople(slot.id, input.day)).filter((person) => inScope(person.startTime));
  const links = (await db
    .select()
    .from(venueSlotEvents)
    .where(and(eq(venueSlotEvents.slotId, slot.id), eq(venueSlotEvents.day, input.day))))
    .filter((link) => inScope(link.startTime));

  const result: CancelSlotDateResult = { ok: true, day: input.day, refunded: 0, freeCancelled: 0, failed: [], people };
  const eventReason = reason
    ? `Cancelled by the venue: ${reason}`
    : input.why === "withdrawn" ? "The venue took this slot down" : input.why === "blocked" ? "The venue closed this day" : "Cancelled by the venue";

  // Paid times: each hidden event is cancelled and refunded as a whole.
  for (const link of links) {
    const outcome = await cancelEventAndRefund(link.experienceId, eventReason, {
      notifyBuyer: async ({ booking, buyer, paid, held, amountLabel }) => {
        const timeLine = slotWhenLine(input.day, link.startTime);
        await Promise.allSettled([
          buyer?.email
            ? sendSlotDateCancelledParticipantEmail({
                to: buyer.email,
                firstName: buyer.firstName,
                title: slot.title,
                venueName: venue.name,
                when: timeLine,
                outcome: !paid ? "cancelled" : held ? "hold_released" : "refunded",
                amountLabel,
                reason,
                bookingKey: booking.id,
              })
            : Promise.resolve(null),
          storage.addUserNotice({
            userId: booking.userId,
            noticeKey: `slot-date-cancelled:${booking.id}`,
            kind: "slot_booking",
            title: `Cancelled by the venue: ${slot.title}`,
            body: `${timeLine} at ${venue.name}. ${paid ? (held ? "The hold on your card is released." : `You get a full refund of ${amountLabel}.`) : "Nothing was charged."}`,
            link: "/my-bookings",
          }),
        ]);
      },
    });
    if (!outcome.ok) {
      // Its payout has already gone out: a person has to look (only a past date).
      result.failed.push({ bookingId: link.experienceId, message: outcome.message });
      continue;
    }
    result.refunded += outcome.refunded;
    result.freeCancelled += outcome.freeCancelled;
    result.failed.push(...outcome.failed);
    // The slot's own rows of those bookings say cancelled too (spots already
    // read the event booking's status).
    await db
      .update(venueSlotBookings)
      .set({ status: "cancelled", cancelledAt: now, updatedAt: now })
      .where(and(eq(venueSlotBookings.experienceId, link.experienceId), eq(venueSlotBookings.status, "confirmed")));
  }

  // Free times: the bookings are cancelled and the people told.
  const free = people.filter((person) => person.slotBookingId);
  if (free.length) {
    await db
      .update(venueSlotBookings)
      .set({ status: "cancelled", cancelledAt: now, updatedAt: now })
      .where(and(inArray(venueSlotBookings.id, free.map((person) => person.slotBookingId!)), eq(venueSlotBookings.status, "confirmed")));
    result.freeCancelled += free.length;
    for (const person of free) {
      const timeLine = slotWhenLine(input.day, person.startTime);
      await Promise.allSettled([
        person.email
          ? sendSlotDateCancelledParticipantEmail({
              to: person.email,
              firstName: person.name.split(" ")[0],
              title: slot.title,
              venueName: venue.name,
              when: timeLine,
              outcome: "cancelled",
              amountLabel: formatCancellationAmount(0, slot.currency || "eur"),
              reason,
              bookingKey: `free:${person.slotBookingId}`,
            })
          : Promise.resolve(null),
        storage.addUserNotice({
          userId: person.userId,
          noticeKey: `slot-date-cancelled:free:${person.slotBookingId}`,
          kind: "slot_booking",
          title: `Cancelled by the venue: ${slot.title}`,
          body: `${timeLine} at ${venue.name}. Your booking is cancelled.`,
          link: "/plan",
        }),
      ]);
    }
  }

  // The venue's confirmation: its email and a bell notice.
  const dayLine = slotWhenLine(input.day, dateTimes.startTime, dateTimes.endTime);
  const active = people.filter((person) => person.status === "booked");
  // Cancelled earlier without a refund: refunded now too, and the venue is told.
  const kept = people.filter((person) => person.status === "kept");
  await Promise.allSettled([
    contact.email
      ? sendSlotDateCancelledVenueEmail({
          to: contact.email,
          firstName: contact.firstName,
          title: slot.title,
          when: dayLine,
          people: active.map((person) => ({ name: person.name, people: person.people, outcome: person.paid ? "refunded" : "cancelled" })),
          kept: kept.map((person) => ({ name: person.name, people: person.people })),
          failed: result.failed.length,
          why: input.why,
          key: `${slot.id}:${input.day}`,
        })
      : Promise.resolve(null),
    venue.createdBy
      ? storage.addUserNotice({
          userId: venue.createdBy,
          noticeKey: `slot-date-cancelled:${slot.id}:${input.day}:venue`,
          kind: "slot_booking",
          title: `Date cancelled: ${slot.title}`,
          body: `${dayLine}. ${slotDateCancelledSummary(active, kept)}`,
          link: "/venue-dashboard?tab=schedule",
        })
      : Promise.resolve(),
  ]);

  if (result.failed.length) {
    console.error(`[Slot date cancel] ${slot.id} ${input.day}: ${result.failed.length} refund(s) failed:`, result.failed);
  }
  console.log(`[Slot date cancel] ${slot.id} ${input.day} (${input.why}): ${result.refunded} refunded, ${result.freeCancelled} free cancelled`);
  return result;
}

/** The venue's bell line after a date was cancelled: who was refunded. */
export function slotDateCancelledSummary(
  booked: Array<{ people: number }>,
  kept: Array<{ people: number }>,
): string {
  const bookedCount = booked.reduce((sum, person) => sum + person.people, 0);
  const keptCount = kept.reduce((sum, person) => sum + person.people, 0);
  const parts = [
    bookedCount ? `${bookedCount} booked, all refunded in full and told.` : "",
    keptCount ? `${keptCount} who cancelled earlier without a refund ${keptCount === 1 ? "is" : "are"} refunded too.` : "",
  ].filter(Boolean);
  return parts.length ? parts.join(" ") : "Nobody had booked it.";
}

// ── Taking a slot down, or blocking a day, with people booked ──────────────

export type AffectedDate = {
  slotId: string;
  title: string;
  day: string;
  when: string;
  people: Array<{ name: string; people: number; startTime: string; paid: boolean; amountLabel: string; status: "booked" | "kept" }>;
};

/**
 * Dates from today on with bookings that would be left behind: for some
 * slots, optionally only between two days. Times of today that already began
 * are left out.
 */
export async function affectedDates(
  slots: Array<{ id: string; title: string; currency?: string | null; startTime: string; endTime: string }>,
  range: { from?: string; to?: string } = {},
  now: Date = new Date(),
): Promise<AffectedDate[]> {
  if (!slots.length) return [];
  const today = cityNow(now).day;
  const from = range.from && range.from > today ? range.from : today;
  const ids = slots.map((slot) => slot.id);
  const [eventDays, freeDays] = await Promise.all([
    db
      .select({ slotId: venueSlotEvents.slotId, day: venueSlotEvents.day })
      .from(venueSlotEvents)
      .where(and(inArray(venueSlotEvents.slotId, ids), gte(venueSlotEvents.day, from), range.to ? lte(venueSlotEvents.day, range.to) : undefined)),
    db
      .select({ slotId: venueSlotBookings.slotId, day: venueSlotBookings.day })
      .from(venueSlotBookings)
      .where(and(
        inArray(venueSlotBookings.slotId, ids),
        gte(venueSlotBookings.day, from),
        range.to ? lte(venueSlotBookings.day, range.to) : undefined,
        eq(venueSlotBookings.status, "confirmed"),
        isNull(venueSlotBookings.bookingId),
      )),
  ]);
  const keys = Array.from(new Set([...eventDays, ...freeDays].map((row) => `${row.slotId}|${String(row.day).slice(0, 10)}`))).sort();
  const out: AffectedDate[] = [];
  for (const key of keys) {
    const [slotId, day] = key.split("|");
    const slot = slots.find((entry) => entry.id === slotId)!;
    const people = (await slotDatePeople(slotId, day)).filter((person) => !hasStarted(day, person.startTime, now));
    if (!people.length) continue;
    const times = slotDateTimes(slot, await slotDateRow(slotId, day));
    out.push({
      slotId,
      title: slot.title,
      day,
      when: slotWhenLine(day, times.startTime, times.endTime),
      people: people.map((person) => ({
        name: person.name,
        people: person.people,
        startTime: person.startTime,
        paid: person.paid,
        amountLabel: formatCancellationAmount(person.amount, slot.currency || "eur"),
        status: person.status,
      })),
    });
  }
  return out.sort((a, b) => a.day.localeCompare(b.day) || a.title.localeCompare(b.title));
}

export type GuardAnswer = { status: number; body: Record<string, unknown> } | null;

/**
 * Before a change that would leave bookings behind: with none, null (go
 * ahead). With some and no confirmation, a 409 listing the dates and people,
 * so the venue can confirm. Confirmed: every affected date is cancelled and
 * refunded, then null, or a 502 when a refund could not go through yet (the
 * change is not made; trying again retries the refund).
 */
async function guardDates(
  affected: AffectedDate[],
  confirmed: boolean,
  actorId: string | null,
  why: DateCancelWhy,
  message: string,
): Promise<GuardAnswer> {
  if (!affected.length) return null;
  if (!confirmed) {
    const count = affected.reduce((sum, date) => sum + date.people.filter((person) => person.status === "booked").reduce((total, person) => total + person.people, 0), 0);
    return {
      status: 409,
      body: { code: "slot_has_bookings", message, people: count, affected },
    };
  }
  const failed: Array<{ bookingId: string; message: string }> = [];
  for (const date of affected) {
    const outcome = await cancelSlotDate({ slotId: date.slotId, day: date.day, actorId, why, onlyNotStarted: true });
    failed.push(...outcome.failed);
  }
  if (failed.length) {
    return {
      status: 502,
      body: {
        code: "refund_failed",
        message: `The dates are cancelled, but ${failed.length === 1 ? "one refund" : `${failed.length} refunds`} could not go through yet, so nothing else was changed. Please try again in a few minutes.`,
        failed,
      },
    };
  }
  return null;
}

/**
 * The hidden events of coming times nobody is booked on, from `range.from`
 * (or today) to `range.to`: made by a checkout that was opened and not paid
 * (yet). Taking the slot down or closing the day lets them go and cancels
 * them (retireSlotEvent), so a payment that still finishes is refunded
 * instead of landing on a slot that was taken down or a day that was closed.
 * Dates with people were cancelled with their refunds first (`handled`); a
 * time that has begun is left alone.
 *
 * A time someone booked before keeps its link: its guest list still shows
 * who booked and was refunded, and the venue's calendar its Cancelled entry.
 * A date the venue had already cancelled is left as it is (its events were
 * cancelled and refunded then). A time whose people all cancelled since only
 * has its event cancelled, so a late payment is still refunded; it opens again
 * if the time can be booked again (reopenSlotEvent).
 */
async function retireEmptySlotTimes(
  slotIds: string[],
  range: { from?: string; to?: string },
  handled: AffectedDate[],
  reason: string,
  now: Date = new Date(),
): Promise<number> {
  if (!slotIds.length) return 0;
  const today = cityNow(now).day;
  const from = range.from && range.from > today ? range.from : today;
  const done = new Set(handled.map((date) => `${date.slotId}|${date.day}`));
  const [links, cancelledDates] = await Promise.all([
    db
      .select()
      .from(venueSlotEvents)
      .where(and(inArray(venueSlotEvents.slotId, slotIds), gte(venueSlotEvents.day, from), range.to ? lte(venueSlotEvents.day, range.to) : undefined)),
    db
      .select({ slotId: venueOpenSlotDates.slotId, day: venueOpenSlotDates.day })
      .from(venueOpenSlotDates)
      .where(and(
        inArray(venueOpenSlotDates.slotId, slotIds),
        gte(venueOpenSlotDates.day, from),
        range.to ? lte(venueOpenSlotDates.day, range.to) : undefined,
        eq(venueOpenSlotDates.status, "cancelled"),
      )),
  ]);
  const cancelled = new Set(cancelledDates.map((row) => `${row.slotId}|${String(row.day).slice(0, 10)}`));
  let retired = 0;
  for (const link of links) {
    const day = String(link.day).slice(0, 10);
    const key = `${link.slotId}|${day}`;
    if (done.has(key) || cancelled.has(key) || hasStarted(day, link.startTime, now)) continue;
    const history = await db.select().from(bookings).where(eq(bookings.experienceId, link.experienceId));
    // Someone booked it meanwhile: their date is the guard's to cancel, never let go here.
    if (history.some((booking) => countsTowardsGroup(booking) || keptPayment(booking))) continue;
    if (history.length) {
      await db
        .update(experiences)
        .set({ status: "cancelled", cancelledAt: now, cancellationReason: reason } as any)
        .where(eq(experiences.id, link.experienceId));
    } else {
      await retireSlotEvent(db, link, reason, now);
    }
    retired += 1;
  }
  return retired;
}

/** Taking a slot down (status withdrawn) with people booked on its coming dates. */
export async function withdrawSlotGuard(slotId: string, actorId: string | null, confirmed: boolean): Promise<GuardAnswer> {
  const [slot] = await db.select().from(venueOpenSlots).where(eq(venueOpenSlots.id, slotId)).limit(1);
  if (!slot) return null;
  const affected = await affectedDates([slot]);
  const answer = await guardDates(
    affected,
    confirmed,
    actorId,
    "withdrawn",
    "People are booked on this slot. Taking it down cancels their bookings and refunds them in full.",
  );
  if (answer) return answer;
  await retireEmptySlotTimes([slot.id], {}, affected, "The venue took this slot down");
  return null;
}

const dayOf = (value: Date | string) => new Date(value).toISOString().slice(0, 10);

/**
 * Blocking whole days with people booked on a slot of the venue those days.
 * `alreadyClosed`: the days a block being changed closed before; their people
 * were asked about then (or kept on purpose), so only the days it adds count.
 * `message`: what the venue is asked, when the days close for another reason
 * than a block it makes itself (a deal it accepts).
 */
export async function blockDaysGuard(
  venueId: string,
  startDate: Date | string,
  endDate: Date | string,
  actorId: string | null,
  confirmed: boolean,
  options: { alreadyClosed?: { startDate: Date | string; endDate: Date | string } | null; message?: string } = {},
): Promise<GuardAnswer> {
  const from = dayOf(startDate);
  const to = dayOf(endDate);
  const slots = await db.select().from(venueOpenSlots).where(eq(venueOpenSlots.venueId, venueId));
  const before = options.alreadyClosed ? { from: dayOf(options.alreadyClosed.startDate), to: dayOf(options.alreadyClosed.endDate) } : null;
  const affected = (await affectedDates(slots, { from, to }))
    .filter((date) => !before || date.day < before.from || date.day > before.to);
  const answer = await guardDates(
    affected,
    confirmed,
    actorId,
    "blocked",
    options.message || "People are booked on this day. Blocking it cancels their bookings and refunds them in full.",
  );
  if (answer) return answer;
  await retireEmptySlotTimes(slots.map((slot) => slot.id), { from, to }, affected, "The venue closed this day");
  return null;
}

/**
 * A day closed with nobody there to confirm refunds: the venue's own calendar
 * (iCal import) or a deal the organiser accepted. Nobody is cancelled: the
 * people booked keep their booking, and the venue gets a bell notice per
 * booked date, linking to that date, so it can cancel it (and refund them)
 * if the class can't go ahead. Once per date and cause. How many were sent.
 */
export async function tellVenueOfBookedClosedDays(
  venueId: string,
  closed: Array<{ startDate: Date | string; endDate: Date | string }>,
  cause: { key: string; line: string },
  now: Date = new Date(),
): Promise<number> {
  const ranges = closed.map((block) => ({ from: dayOf(block.startDate), to: dayOf(block.endDate) }));
  if (!ranges.length) return 0;
  const [venue] = await db.select({ ownerId: venues.createdBy }).from(venues).where(eq(venues.id, venueId)).limit(1);
  if (!venue?.ownerId) return 0;
  const slots = await db.select().from(venueOpenSlots).where(eq(venueOpenSlots.venueId, venueId));
  const from = ranges.reduce((first, range) => (range.from < first ? range.from : first), ranges[0].from);
  const to = ranges.reduce((last, range) => (range.to > last ? range.to : last), ranges[0].to);
  const affected = (await affectedDates(slots, { from, to }, now))
    .filter((date) => ranges.some((range) => date.day >= range.from && date.day <= range.to))
    .filter((date) => date.people.some((person) => person.status === "booked"));
  for (const date of affected) {
    const booked = date.people.filter((person) => person.status === "booked");
    const times = Array.from(new Set(booked.map((person) => person.startTime))).sort();
    const count = booked.reduce((sum, person) => sum + person.people, 0);
    await storage.addUserNotice({
      userId: venue.ownerId,
      noticeKey: `slot-day-closed:${cause.key}:${date.slotId}:${date.day}`,
      kind: "slot_booking",
      title: `Booked on a day you closed: ${date.title}`,
      body: `${formatSlotDay(date.day)}, ${times.join(", ")}: ${count === 1 ? "1 person is" : `${count} people are`} booked. ${cause.line} Their bookings stand and nobody else can book. Cancel the date to refund them if the class can't go ahead.`,
      link: slotSchedulePath(date.slotId, date.day),
    });
  }
  return affected.length;
}

// ── Late bookings on a date the venue cancelled ────────────────────────────

/**
 * A payment that finished after the venue cancelled the date (the checkout
 * was open while it did): the booking is refunded at once, like everyone
 * else's on the date. True when the event was cancelled.
 */
export async function refundIfDateCancelled(experienceId: string): Promise<boolean> {
  const [event] = await db.select({ status: experiences.status }).from(experiences).where(eq(experiences.id, experienceId)).limit(1);
  if (event?.status !== "cancelled") return false;
  const [link] = await db.select().from(venueSlotEvents).where(eq(venueSlotEvents.experienceId, experienceId)).limit(1);
  if (!link) return false;
  const contact = await slotVenueContact(link.slotId);
  const day = String(link.day).slice(0, 10);
  await cancelEventAndRefund(experienceId, "Cancelled by the venue", {
    notifyBuyer: async ({ booking, buyer, paid, held, amountLabel }) => {
      if (!buyer?.email || !contact) return;
      await sendSlotDateCancelledParticipantEmail({
        to: buyer.email,
        firstName: buyer.firstName,
        title: contact.slot.title,
        venueName: contact.venue.name,
        when: slotWhenLine(day, link.startTime),
        outcome: !paid ? "cancelled" : held ? "hold_released" : "refunded",
        amountLabel,
        bookingKey: booking.id,
      });
    },
  }).catch((error: any) => console.error(`[Slot date cancel] Late booking on ${experienceId} not refunded:`, error?.message || error));
  return true;
}

// ── Routes ─────────────────────────────────────────────────────────────────

function signedInId(req: any): string | null {
  return req.user?.claims?.sub || req.user?.id || null;
}

/** The slot, when this account is its venue's owner or an admin. Answers the request otherwise. */
async function ownedSlot(req: any, res: any) {
  const userId = signedInId(req);
  if (!userId) {
    res.status(401).json({ message: "Unauthorized" });
    return null;
  }
  const [row] = await db
    .select({ slot: venueOpenSlots, ownerId: venues.createdBy })
    .from(venueOpenSlots)
    .innerJoin(venues, eq(venueOpenSlots.venueId, venues.id))
    .where(eq(venueOpenSlots.id, req.params.id))
    .limit(1);
  if (!row) {
    res.status(404).json({ message: "Slot not found" });
    return null;
  }
  if (row.ownerId !== userId) {
    const [user] = await db.select({ role: users.role }).from(users).where(eq(users.id, userId)).limit(1);
    if (user?.role !== "admin") {
      res.status(403).json({ message: "Only the venue can cancel a date of this slot" });
      return null;
    }
  }
  return { slot: row.slot, userId };
}

const cancelDateSchema = z.object({ reason: z.string().trim().max(500).optional().nullable() });

export function registerSlotDateCancellationRoutes(app: Express) {
  // One date of a slot, for the venue: whether it is cancelled, and who is booked.
  app.get("/api/venue-open-slots/:id/dates/:day", isAuthenticated, async (req: any, res) => {
    try {
      const owned = await ownedSlot(req, res);
      if (!owned) return;
      const day = String(req.params.day);
      if (!DAY.test(day)) return res.status(400).json({ message: "Pick a date" });
      const [row, people] = await Promise.all([slotDateRow(owned.slot.id, day), slotDatePeople(owned.slot.id, day)]);
      const active = people.filter((person) => person.status === "booked");
      // The date's own times when the venue changed them (Edit this date).
      const times = slotDateTimes(owned.slot, row);
      res.json({
        slotId: owned.slot.id,
        day,
        when: slotWhenLine(day, times.startTime, times.endTime),
        status: row?.status === "cancelled" ? "cancelled" : "open",
        cancelledAt: row?.status === "cancelled" ? row.cancelledAt : null,
        reason: row?.status === "cancelled" ? row.reason : null,
        past: day < cityNow().day,
        // Every time of the date has begun: it can no longer be cancelled.
        started: day < cityNow().day || slotDateStarted(owned.slot, row, day, people.map((person) => person.startTime)),
        booked: active.reduce((sum, person) => sum + person.people, 0),
        people: active.map((person) => ({
          name: person.name,
          people: person.people,
          startTime: person.startTime,
          paid: person.paid,
          amountLabel: formatCancellationAmount(person.amount, owned.slot.currency || "eur"),
        })),
        // Cancelled earlier without a refund: cancelling the date refunds them too.
        kept: people.filter((person) => person.status === "kept").map((person) => ({
          name: person.name,
          people: person.people,
          startTime: person.startTime,
          paid: person.paid,
          amountLabel: formatCancellationAmount(person.amount, owned.slot.currency || "eur"),
        })),
      });
    } catch (error) {
      console.error("Error loading a slot date:", error);
      res.status(500).json({ message: "Failed to load that date" });
    }
  });

  // The venue cancels one date: everyone on it is refunded in full (122.4).
  app.post("/api/venue-open-slots/:id/dates/:day/cancel", isAuthenticated, async (req: any, res) => {
    try {
      const owned = await ownedSlot(req, res);
      if (!owned) return;
      const day = String(req.params.day);
      if (!DAY.test(day)) return res.status(400).json({ message: "Pick a date" });
      const parsed = cancelDateSchema.safeParse(req.body ?? {});
      if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message || "Check the reason" });
      if (day < cityNow().day) return res.status(400).json({ message: "This date has passed, so it can't be cancelled" });
      const runs = slotOccurrences(owned.slot as any, day, 1).includes(day);
      const onDate = await slotDatePeople(owned.slot.id, day);
      if (!runs && !onDate.length) {
        return res.status(400).json({ message: "This slot doesn't run on that date" });
      }
      // A class that has begun (or ended) is not called off afterwards: its
      // participants and no-shows are paid for (122.7). Times of today still
      // to come can be cancelled; the ones that began are left as they are.
      const row = await slotDateRow(owned.slot.id, day);
      if (row?.status !== "cancelled" && slotDateStarted(owned.slot, row, day, onDate.map((person) => person.startTime))) {
        return res.status(409).json({ message: "This date has started, so it can't be cancelled any more.", code: "slot_date_started" });
      }
      const result = await cancelSlotDate({
        slotId: owned.slot.id,
        day,
        actorId: owned.userId,
        reason: parsed.data.reason ?? null,
        why: "venue",
        // Pressed again to retry a refund of a date cancelled earlier: every
        // time of it, started since or not.
        onlyNotStarted: row?.status !== "cancelled",
      });
      const booked = result.people.filter((person) => person.status === "booked");
      const people = booked.reduce((sum, person) => sum + person.people, 0);
      const keptPeople = result.people.filter((person) => person.status === "kept").reduce((sum, person) => sum + person.people, 0);
      const keptLine = keptPeople
        ? ` ${keptPeople === 1 ? "1 person" : `${keptPeople} people`} who cancelled earlier without a refund ${keptPeople === 1 ? "gets" : "get"} their money back too.`
        : "";
      const status = result.failed.length ? 502 : 200;
      res.status(status).json({
        day,
        status: "cancelled",
        refunded: result.refunded,
        freeCancelled: result.freeCancelled,
        failed: result.failed.length,
        people,
        message: result.failed.length
          ? `The date is cancelled, but ${result.failed.length === 1 ? "one refund" : `${result.failed.length} refunds`} could not go through yet. Press Cancel this date again in a few minutes to retry.`
          : people
            ? `Cancelled. ${people === 1 ? "The 1 person" : `All ${people} people`} booked ${people === 1 ? "is" : "are"} refunded in full and told by email.${keptLine}`
            : keptPeople
              ? `Cancelled. Nobody was booked any more.${keptLine}`
              : "Cancelled. Nobody had booked it.",
      });
    } catch (error) {
      console.error("Error cancelling a slot date:", error);
      res.status(500).json({ message: "Failed to cancel that date" });
    }
  });
}
