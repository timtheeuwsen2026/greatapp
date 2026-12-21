import type { Express } from "express";
import { and, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { db } from "./db";
import { bookings, users, venueOpenSlotDates, venueOpenSlots, venueSlotBookings, venueSlotEvents, venues, experiences } from "@shared/schema";
import {
  applySlotDate,
  formatSlotDay,
  moveSlotTime,
  slotDateException,
  slotDateOverrides,
  slotDatesBetween,
  slotTimes,
  type SlotDateException,
  type SlotSeries,
  type SlotTime,
} from "@shared/venueOpenSlots";
import { isAuthenticated } from "./supabaseAuth";
import { refuseSlotOnUnapprovedVenue } from "./venueSlotGate";
import { cityNow, heldSpot } from "./slotBookings";
import { slotDateExceptionOut } from "./slotDates";
import { SLOT_TICKET_ID, slotTicketName, syncSlotEvent } from "./slotCheckout";
import { storage } from "./storage";

/**
 * A weekly slot and its dates (point 122.2): "Edit this date" in the
 * Schedule, and keeping what was already booked in step when a date or the
 * whole series changes.
 *
 *   PUT  /api/venue-open-slots/:id/dates/:day        { startTime?, endTime?, spots?, pricePerPerson? }
 *   POST /api/venue-open-slots/:id/dates/:day/reset  the date is the series again
 *
 * A changed date is a venue_open_slot_dates row with status changed, holding
 * only what differs from the series. ("Cancel this date", with its refunds,
 * writes status cancelled: server routes of the refunds work, not here.)
 *
 * When a date changes, or the series changes under dates already booked:
 *   - the hidden event of each booked time (server/slotCheckout.ts) gets the
 *     new time, price and spots for future buyers; bookings already made keep
 *     what they paid;
 *   - spots never go below the people already booked, a booked time never
 *     drops out of its date, and a booked date never drops out of the series:
 *     the change is refused with a clear message instead;
 *   - when the time of a booked date moves, the people booked get a notice.
 */

type CityNow = { day: string; clock: string; at?: Date };
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Executor = Tx | typeof db;

/** One time of a date that people booked, or that has a hidden event. */
export type BookedTime = {
  day: string;
  start: string;
  /** People whose spot counts (paid, card held, or a free booking). */
  held: number;
  userIds: string[];
  link: { id: string; experienceId: string } | null;
};

export type DateMove = BookedTime & {
  /** The time it becomes. */
  to: SlotTime;
  /** The time it was, when known. */
  was: SlotTime | null;
  /** The slot as it is on that date after the change. */
  date: SlotSeries & Record<string, any>;
};

export type SeriesPlan = { problem: string | null; moves: DateMove[]; drops: BookedTime[] };

function people(count: number): string {
  return `${count} ${count === 1 ? "person" : "people"}`;
}

/**
 * What a change of a slot or of one date does to the times already booked:
 * which move where, which empty hidden events are let go, or why the change
 * can't be made. `before` and `after` are the series with its exceptions.
 * Times that have started are left as they are.
 */
export function planSeriesChange(
  before: { series: SlotSeries & Record<string, any>; exceptions: SlotDateException[] },
  after: { series: SlotSeries & Record<string, any>; exceptions: SlotDateException[] },
  times: BookedTime[],
  now: CityNow,
): SeriesPlan {
  const moves: DateMove[] = [];
  const drops: BookedTime[] = [];
  const sorted = times.slice().sort((a, b) => a.day.localeCompare(b.day) || a.start.localeCompare(b.start));
  for (const time of sorted) {
    if (time.day < now.day || (time.day === now.day && time.start <= now.clock)) continue;
    const beforeDate = applySlotDate(before.series, slotDateException(before.series, time.day, before.exceptions));
    const [entry] = slotDatesBetween(after.series, time.day, time.day, { today: now.day, exceptions: after.exceptions, includeCancelled: true });
    // A cancelled date is handled where it is cancelled (with its refunds).
    if (entry?.status === "cancelled") continue;
    const when = `${formatSlotDay(time.day)}, ${time.start}`;
    if (!entry) {
      if (time.held > 0) return { problem: `${people(time.held)} booked ${when}. Keep that date in the slot, or cancel the date first.`, moves: [], drops: [] };
      if (time.link) drops.push(time);
      continue;
    }
    const to = moveSlotTime(beforeDate as any, entry.slot as any, time.start);
    const late = !!to && time.day === now.day && to.start <= now.clock;
    if (!to || late) {
      if (time.held > 0) {
        return {
          problem: late
            ? `${people(time.held)} booked ${when}. The new time would already have started.`
            : `${people(time.held)} booked ${when}. Keep that time in the date, or cancel the date first.`,
          moves: [],
          drops: [],
        };
      }
      if (time.link) drops.push(time);
      continue;
    }
    const was = slotTimes(beforeDate as any).find((entry) => entry.start === time.start) ?? null;
    moves.push({ ...time, to, was, date: entry.slot });
  }

  // Two times that become one: their people add up, and only one hidden event can stay.
  const byTarget = new Map<string, DateMove[]>();
  for (const move of moves) {
    const key = `${move.day}|${move.to.start}`;
    byTarget.set(key, [...(byTarget.get(key) ?? []), move]);
  }
  const kept: DateMove[] = [];
  for (const group of Array.from(byTarget.values())) {
    const held = group.reduce((sum, move) => sum + move.held, 0);
    const spots = Number(group[0].date.spots) || 0;
    const when = `${group[0].to.start} on ${formatSlotDay(group[0].day)}`;
    if (held > spots) {
      return { problem: `${people(held)} booked ${when}. Spots can't go below ${held}.`, moves: [], drops: [] };
    }
    const withEvent = group.filter((move) => move.link);
    if (withEvent.filter((move) => move.held > 0).length > 1) {
      return { problem: `People booked more than one time that would become ${when}. Keep the times as they are, or cancel the date first.`, moves: [], drops: [] };
    }
    // The event with people stays; the others have nobody (checked above) and are let go.
    const keep = withEvent.find((move) => move.held > 0) ?? withEvent[0] ?? null;
    for (const move of group) {
      if (move.link && move !== keep) drops.push(move);
      else kept.push(move);
    }
  }
  return { problem: null, moves: kept, drops };
}

/** The booked times and hidden events of a slot, from `fromDay` (to `toDay`). */
export async function bookedTimes(executor: Executor, slotId: string, fromDay: string, toDay?: string): Promise<BookedTime[]> {
  const [rows, links] = await Promise.all([
    executor
      .select({ day: venueSlotBookings.day, start: venueSlotBookings.startTime, people: venueSlotBookings.people, userId: venueSlotBookings.userId })
      .from(venueSlotBookings)
      .leftJoin(bookings, eq(bookings.id, venueSlotBookings.bookingId))
      .where(and(
        eq(venueSlotBookings.slotId, slotId),
        gte(venueSlotBookings.day, fromDay),
        toDay ? lte(venueSlotBookings.day, toDay) : undefined,
        heldSpot(),
      )),
    executor
      .select({ id: venueSlotEvents.id, day: venueSlotEvents.day, start: venueSlotEvents.startTime, experienceId: venueSlotEvents.experienceId })
      .from(venueSlotEvents)
      .where(and(
        eq(venueSlotEvents.slotId, slotId),
        gte(venueSlotEvents.day, fromDay),
        toDay ? lte(venueSlotEvents.day, toDay) : undefined,
      )),
  ]);
  const out = new Map<string, BookedTime>();
  const entry = (day: string, start: string) => {
    const key = `${day}|${start}`;
    const found = out.get(key) ?? { day, start, held: 0, userIds: [], link: null };
    out.set(key, found);
    return found;
  };
  for (const row of rows) {
    const time = entry(String(row.day).slice(0, 10), row.start);
    time.held += Number(row.people) || 0;
    if (!time.userIds.includes(row.userId)) time.userIds.push(row.userId);
  }
  for (const link of links) entry(String(link.day).slice(0, 10), link.start).link = { id: link.id, experienceId: link.experienceId };
  return Array.from(out.values());
}

/**
 * Carries out a plan inside the transaction that changes the slot or date:
 * empty hidden events let go, booked rows and hidden events moved to their
 * new time, and every hidden event left given the date's time, price and spots.
 */
export async function applySeriesPlan(
  tx: Tx,
  slotId: string,
  plan: SeriesPlan,
  venue: { name: string; coverImageUrl: string | null },
): Promise<void> {
  for (const drop of plan.drops) {
    if (!drop.link) continue;
    await tx.delete(venueSlotEvents).where(eq(venueSlotEvents.id, drop.link.id));
    // An event nobody ever booked is put away; one with old (cancelled) bookings stays as their record.
    const [anyBooking] = await tx.select({ id: bookings.id }).from(bookings).where(eq(bookings.experienceId, drop.link.experienceId)).limit(1);
    if (!anyBooking) await tx.update(experiences).set({ archivedAt: new Date() }).where(eq(experiences.id, drop.link.experienceId));
  }
  const moving = plan.moves.filter((move) => move.to.start !== move.start || (move.was && move.was.end !== move.to.end));
  // The rows of each moving time, read before any of them moves.
  const rowIds = new Map<DateMove, string[]>();
  for (const move of moving) {
    const rows = await tx
      .select({ id: venueSlotBookings.id })
      .from(venueSlotBookings)
      .where(and(eq(venueSlotBookings.slotId, slotId), eq(venueSlotBookings.day, move.day), eq(venueSlotBookings.startTime, move.start)));
    rowIds.set(move, rows.map((row) => row.id));
  }
  // Two steps, so a time moving onto another moving time never meets it.
  const linked = moving.filter((move) => move.link);
  for (const [index, move] of Array.from(linked.entries())) {
    await tx.update(venueSlotEvents).set({ startTime: `~${index}` }).where(eq(venueSlotEvents.id, move.link!.id));
  }
  for (const move of linked) {
    await tx.update(venueSlotEvents).set({ startTime: move.to.start }).where(eq(venueSlotEvents.id, move.link!.id));
  }
  for (const move of moving) {
    const ids = rowIds.get(move) ?? [];
    if (!ids.length) continue;
    await tx
      .update(venueSlotBookings)
      .set({ startTime: move.to.start, endTime: move.to.end, updatedAt: new Date() })
      .where(inArray(venueSlotBookings.id, ids));
  }
  // The ticket of a slot time is named after its time ("18:00 to 19:00"), and
  // My bookings, the check-in list and the order sheet show that name: the
  // bookings already made move with their time, so their ticket says so.
  for (const move of linked) {
    await tx
      .update(bookings)
      .set({ ticketName: slotTicketName(move.to) })
      .where(and(eq(bookings.experienceId, move.link!.experienceId), eq(bookings.ticketSkuId, SLOT_TICKET_ID)));
  }
  for (const move of plan.moves) {
    if (move.link) await syncSlotEvent(tx, move.link.experienceId, move.date, venue, move.day, move.to);
  }
}

/** The people booked on a time that moved are told the new time (the bell). Never stops the change. */
export async function tellMovedTimes(slot: { id: string; title: string }, venueName: string | null, plan: SeriesPlan): Promise<void> {
  const moved = plan.moves.filter((move) => move.userIds.length && (move.to.start !== move.start || (move.was && move.was.end !== move.to.end)));
  await Promise.all(moved.flatMap((move) => move.userIds.map((userId) => storage.addUserNotice({
    userId,
    noticeKey: `slot-date-moved:${slot.id}:${move.day}:${move.start}>${move.to.start}-${move.to.end}:${userId}`,
    kind: "slot_booking",
    title: `New time: ${slot.title}`,
    body: `${formatSlotDay(move.day)}${venueName ? ` at ${venueName}` : ""} is now ${move.to.start} to ${move.to.end}. Your booking moves with it.`,
    link: "/plan",
  })))).catch((error) => console.error("Slot time-change notice failed:", error));
}

/** The exceptions of one slot from `fromDay` on, read inside a transaction. */
export async function exceptionsOf(executor: Executor, slotId: string, fromDay: string): Promise<SlotDateException[]> {
  const rows = await executor
    .select()
    .from(venueOpenSlotDates)
    .where(and(eq(venueOpenSlotDates.slotId, slotId), gte(venueOpenSlotDates.day, fromDay)));
  return rows.map(slotDateExceptionOut);
}

export class SlotChangeProblem extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function signedInId(req: any): string | null {
  return req.user?.claims?.sub || req.user?.id || null;
}

/** The slot when this account may change it; answers otherwise. */
async function ownedSlot(req: any, res: any) {
  const userId = signedInId(req);
  if (!userId) {
    res.status(401).json({ message: "Unauthorized" });
    return null;
  }
  const [row] = await db
    .select({ slot: venueOpenSlots, ownerId: venues.createdBy, venueName: venues.name, venueCover: venues.coverImageUrl })
    .from(venueOpenSlots)
    .innerJoin(venues, eq(venueOpenSlots.venueId, venues.id))
    .where(eq(venueOpenSlots.id, String(req.params.id)))
    .limit(1);
  if (!row) {
    res.status(404).json({ message: "Slot not found" });
    return null;
  }
  if (row.ownerId !== userId) {
    const [user] = await db.select({ role: users.role }).from(users).where(eq(users.id, userId)).limit(1);
    if (user?.role !== "admin") {
      res.status(403).json({ message: "Only the venue can change this slot" });
      return null;
    }
  }
  return row;
}

/**
 * Changes one date of a slot: `bodyOf` gives the date's new time, spots and
 * price from the slot as saved. Refuses what would leave people without their
 * spot; keeps the hidden events in step.
 */
async function changeDate(req: any, res: any, bodyOf: (slot: any) => unknown) {
  try {
    if (await refuseSlotOnUnapprovedVenue(req, res)) return;
    const owned = await ownedSlot(req, res);
    if (!owned) return;
    const day = String(req.params.day || "");
    if (!DAY.test(day)) return res.status(400).json({ message: "Pick a date" });
    const now = cityNow();
    if (day < now.day) return res.status(409).json({ message: "This date has passed." });

    const result = await db.transaction(async (tx) => {
      // One change at a time per slot, and no booking while it moves.
      await tx.execute(sql`SELECT id FROM venue_open_slots WHERE id = ${owned.slot.id} FOR UPDATE`);
      const [slot] = await tx.select().from(venueOpenSlots).where(eq(venueOpenSlots.id, owned.slot.id)).limit(1);
      const exceptions = await exceptionsOf(tx, slot.id, now.day);
      const [entry] = slotDatesBetween(slot, day, day, { today: now.day, exceptions, includeCancelled: true });
      if (!entry) throw new SlotChangeProblem(404, `This slot has no date on ${formatSlotDay(day)}.`);
      if (entry.status === "cancelled") throw new SlotChangeProblem(409, `${formatSlotDay(day)} is cancelled.`);
      if (day === now.day && entry.slot.startTime <= now.clock) {
        throw new SlotChangeProblem(409, "This date has started. You can change dates still to come.");
      }
      const change = slotDateOverrides(slot, bodyOf(slot), entry.slot);
      if (!change.ok) throw new SlotChangeProblem(400, change.message);
      const exception: SlotDateException | null = change.same ? null : { day, status: "changed", ...change.overrides };
      const after = exceptions.filter((row) => row.day !== day).concat(exception ? [exception] : []);
      const plan = planSeriesChange(
        { series: slot, exceptions },
        { series: slot, exceptions: after },
        await bookedTimes(tx, slot.id, day, day),
        now,
      );
      if (plan.problem) throw new SlotChangeProblem(409, plan.problem);
      if (exception) {
        const values = {
          status: "changed",
          startTime: change.overrides.startTime,
          endTime: change.overrides.endTime,
          spots: change.overrides.spots,
          pricePerPerson: change.overrides.pricePerPerson == null ? null : String(change.overrides.pricePerPerson),
          updatedAt: new Date(),
        };
        await tx
          .insert(venueOpenSlotDates)
          .values({ slotId: slot.id, day, ...values })
          .onConflictDoUpdate({ target: [venueOpenSlotDates.slotId, venueOpenSlotDates.day], set: values });
      } else {
        await tx
          .delete(venueOpenSlotDates)
          .where(and(eq(venueOpenSlotDates.slotId, slot.id), eq(venueOpenSlotDates.day, day), eq(venueOpenSlotDates.status, "changed")));
      }
      await applySeriesPlan(tx, slot.id, plan, { name: owned.venueName, coverImageUrl: owned.venueCover ?? null });
      return { slot, exception, plan };
    });

    await tellMovedTimes(result.slot, owned.venueName, result.plan);
    const date = applySlotDate(result.slot, result.exception);
    res.json({
      slotId: result.slot.id,
      day,
      status: result.exception ? "changed" : "scheduled",
      exception: result.exception,
      startTime: date.startTime,
      endTime: date.endTime,
      spots: date.spots,
      pricePerPerson: date.pricePerPerson == null ? null : Number(date.pricePerPerson),
      moved: result.plan.moves.filter((move) => move.to.start !== move.start).length,
    });
  } catch (error) {
    if (error instanceof SlotChangeProblem) return res.status(error.status).json({ message: error.message });
    console.error("Error changing a slot date:", error);
    res.status(500).json({ message: "Failed to change that date" });
  }
}

export function registerSlotDateRoutes(app: Express) {
  // Edit this date: its own time, spots or Great price; the rest of the series stays.
  app.put("/api/venue-open-slots/:id/dates/:day", isAuthenticated, (req: any, res) =>
    changeDate(req, res, () => req.body ?? {}));

  // Back to the series: the date takes the series' time, spots and price again.
  app.post("/api/venue-open-slots/:id/dates/:day/reset", isAuthenticated, (req: any, res) =>
    changeDate(req, res, (slot) => ({
      startTime: slot.startTime,
      endTime: slot.endTime,
      spots: slot.spots,
      pricePerPerson: slot.pricePerPerson,
    })));
}
