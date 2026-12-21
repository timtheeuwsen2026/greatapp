import { and, eq, gte, inArray, isNull } from "drizzle-orm";
import { db } from "./db";
import { bookings, venueOpenSlots, venueSlotBookings, venueSlotEvents, venues } from "@shared/schema";
import { countsTowardsMinimum } from "@shared/groupCount";
import { sumBookingTicketQuantity } from "@shared/ticketDeduction";
import {
  addDays,
  formatSlotDay,
  slotGroupKey,
  slotGroupStart,
  slotIsFree,
  slotMinimum,
  slotMinimumDeadline,
  slotMinScope,
  slotDatesBetween,
  slotStartsAt,
  slotTimes,
} from "@shared/venueOpenSlots";
import { storage } from "./storage";
import { slotDateExceptions } from "./slotDates";

/**
 * The minimum group of an open slot (Tim, 11 Dec), seen from its events.
 *
 * A paid time is a hidden event (server/slotCheckout.ts), so the event
 * minimum-group engine (mvg-scheduler) holds, captures and releases its
 * payments. With a minimum per time each event is its own group, and the
 * engine needs nothing more. With a minimum per day all of that day's times go
 * ahead together: their events count as one group. slotGroupProgress gives the
 * engine that day total.
 *
 * Free times are not events: processFreeSlotMinimums calls off the free times
 * whose minimum was not reached by the deadline, and tells the people.
 */

export type SlotEventLink = typeof venueSlotEvents.$inferSelect;
export type SlotOfEvent = { link: SlotEventLink; slot: typeof venueOpenSlots.$inferSelect };

/** The slot and time behind a hidden event, or null for any other event. */
export async function slotEventForExperience(experienceId: string): Promise<SlotOfEvent | null> {
  if (!experienceId) return null;
  const [row] = await db
    .select({ link: venueSlotEvents, slot: venueOpenSlots })
    .from(venueSlotEvents)
    .innerJoin(venueOpenSlots, eq(venueSlotEvents.slotId, venueOpenSlots.id))
    .where(eq(venueSlotEvents.experienceId, experienceId))
    .limit(1);
  return row ?? null;
}

/** The hidden events of one group: the time's own event, or every event of the day. */
export async function groupEventIds(found: SlotOfEvent): Promise<string[]> {
  const { link, slot } = found;
  if (slotMinScope(slot) !== "day") return [link.experienceId];
  const rows = await db
    .select({ experienceId: venueSlotEvents.experienceId })
    .from(venueSlotEvents)
    .where(and(eq(venueSlotEvents.slotId, slot.id), eq(venueSlotEvents.day, link.day)));
  return rows.map((row) => row.experienceId);
}

/** People who count towards the minimum across some events (test bookings left out, as for events). */
export async function peopleInEvents(experienceIds: string[]): Promise<number> {
  if (!experienceIds.length) return 0;
  const rows = await db
    .select({ status: bookings.status, cancelledAt: bookings.cancelledAt, testPayment: bookings.testPayment, ticketQuantity: bookings.ticketQuantity })
    .from(bookings)
    .where(inArray(bookings.experienceId, experienceIds));
  return sumBookingTicketQuantity(rows.filter(countsTowardsMinimum) as any[]);
}

export type SlotGroupProgress = { count: number; minimum: number; met: boolean; experienceIds: string[] };

/**
 * The group a hidden event belongs to, counted. Null for an event that is not
 * a slot time, or a slot without a minimum. `perDayOnly` returns null for a
 * per-time group, whose event the engine counts by itself.
 */
export async function slotGroupProgress(experienceId: string, options: { perDayOnly?: boolean } = {}): Promise<SlotGroupProgress | null> {
  const found = await slotEventForExperience(experienceId);
  if (!found) return null;
  const minimum = slotMinimum(found.slot);
  if (!minimum) return null;
  if (options.perDayOnly && slotMinScope(found.slot) !== "day") return null;
  const experienceIds = await groupEventIds(found);
  const count = await peopleInEvents(experienceIds);
  return { count, minimum, met: count >= minimum, experienceIds };
}

// ── Free times with a minimum ──────────────────────────────────────────────

type FreeGroup = { key: string; day: string; start: string; deadline: Date; startsAt: Date };

/** The groups of a slot on some days, with their deadline: one per time, or one per day. */
export function freeSlotGroups(slot: any, days: string[]): FreeGroup[] {
  const out: FreeGroup[] = [];
  for (const day of days) {
    const starts = slotMinScope(slot) === "day" ? [slot.startTime] : slotTimes(slot).map((time) => time.start);
    for (const start of starts) {
      const deadline = slotMinimumDeadline(slot, day, start);
      if (!deadline) continue;
      out.push({
        key: slotGroupKey(slot, day, start),
        day,
        start: slotGroupStart(slot, start),
        deadline,
        startsAt: slotStartsAt(day, slotGroupStart(slot, start)),
      });
    }
  }
  return out;
}

/**
 * Free times whose minimum was not reached by the deadline are called off:
 * their bookings are cancelled, and each person and the venue get a notice.
 * Runs with the minimum-group check (every 15 minutes). Idempotent: a group
 * already called off has no bookings left to cancel.
 */
export async function processFreeSlotMinimums(now: Date = new Date()): Promise<{ calledOff: number; cancelled: number }> {
  const result = { calledOff: 0, cancelled: 0 };
  const today = now.toISOString().slice(0, 10);
  const from = addDays(today, -1);
  const to = addDays(today, 1);
  const rows = await db
    .select({ slot: venueOpenSlots, venueName: venues.name, venueOwner: venues.createdBy })
    .from(venueOpenSlots)
    .innerJoin(venues, eq(venueOpenSlots.venueId, venues.id))
    .where(gte(venueOpenSlots.minPeople, 2));
  // Cancelled and changed dates (point 122.2): each date with its own times.
  const exceptions = await slotDateExceptions(rows.map((row) => row.slot.id), from, to);
  for (const { slot, venueName, venueOwner } of rows) {
    const minimum = slotMinimum(slot);
    if (!minimum || !slotIsFree(slot)) continue;
    const groups = slotDatesBetween(slot, from, to, { today, exceptions: exceptions.get(slot.id) ?? [] })
      .flatMap((date) => freeSlotGroups(date.slot, [date.day]))
      // Decided now: the deadline passed, the time has not long gone.
      .filter((group) => group.deadline.getTime() <= now.getTime() && now.getTime() - group.startsAt.getTime() < 12 * 60 * 60 * 1000);
    for (const group of groups) {
      const booked = await db
        .select()
        .from(venueSlotBookings)
        .where(and(
          eq(venueSlotBookings.slotId, slot.id),
          eq(venueSlotBookings.day, group.day),
          eq(venueSlotBookings.status, "confirmed"),
          isNull(venueSlotBookings.bookingId),
          slotMinScope(slot) === "day" ? undefined : eq(venueSlotBookings.startTime, group.start),
        ));
      const count = booked.reduce((sum, row) => sum + (Number(row.people) || 0), 0);
      if (!booked.length || count >= minimum) continue;
      const ids = booked.map((row) => row.id);
      await db
        .update(venueSlotBookings)
        .set({ status: "cancelled", cancelledAt: now, updatedAt: now })
        .where(and(inArray(venueSlotBookings.id, ids), eq(venueSlotBookings.status, "confirmed")));
      result.calledOff += 1;
      result.cancelled += ids.length;
      const when = slotMinScope(slot) === "day" ? formatSlotDay(group.day) : `${formatSlotDay(group.day)}, ${group.start}`;
      await Promise.all([
        ...booked.map((row) => storage.addUserNotice({
          userId: row.userId,
          noticeKey: `slot-minimum-off:${row.id}`,
          kind: "slot_booking",
          title: `Not going ahead: ${slot.title}`,
          body: `${when} at ${venueName}: fewer than ${minimum} people booked, so it is off. Your booking is cancelled.`,
          link: "/plan",
        })),
        storage.addUserNotice({
          userId: venueOwner,
          noticeKey: `slot-minimum-off:${slot.id}:${group.key}`,
          kind: "slot_booking",
          title: `Not going ahead: ${slot.title}`,
          body: `${when}: ${count} of ${minimum} people booked. We cancelled the bookings and told them.`,
          link: "/venue-dashboard?tab=schedule",
        }),
      ]).catch((error) => console.error("[Slot minimum] Notice failed:", error));
    }
  }
  if (result.calledOff) console.log(`[Slot minimum] Called off ${result.calledOff} free time(s), ${result.cancelled} booking(s) cancelled`);
  return result;
}

/** People on free bookings of one group, for the "going ahead" notice. */
export async function freeGroupRows(slot: any, day: string, start: string) {
  return db
    .select()
    .from(venueSlotBookings)
    .where(and(
      eq(venueSlotBookings.slotId, slot.id),
      eq(venueSlotBookings.day, day),
      eq(venueSlotBookings.status, "confirmed"),
      isNull(venueSlotBookings.bookingId),
      slotMinScope(slot) === "day" ? undefined : eq(venueSlotBookings.startTime, start),
    ));
}

