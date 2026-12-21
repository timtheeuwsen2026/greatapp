import type { Express } from "express";
import { and, asc, eq, gte, inArray, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "./db";
import { bookings, venueAvailability, venueOpenSlotDates, venueOpenSlots, venueSlotBookings, venues } from "@shared/schema";
import { SLOT_DATE_CANCELLED_MESSAGE } from "@shared/slotRefundPolicy";
import { GROUP_COUNTED_STATUSES } from "@shared/groupCount";
import {
  addDays,
  formatSlotDay,
  slotBookingOpensAt,
  slotIsExpired,
  slotIsFree,
  slotMinimum,
  slotMinimumDeadline,
  slotMinimumProgress,
  slotMinScope,
  slotDatesBetween,
  slotTicketType,
  slotTimeKey,
  slotTimesWithSpots,
  type OpenSlotInput,
  type SlotAddon,
  type SlotDateException,
} from "@shared/venueOpenSlots";
import { freeGroupRows } from "./slotGroups";
import { slotDateExceptions } from "./slotDates";
import { slotTimeRefusal, slotTimeStillOpen } from "./venueSlotGate";
import { DEFAULT_TIME_ZONE } from "@shared/eventTime";
import { isAuthenticated } from "./supabaseAuth";
import { storage } from "./storage";

/**
 * Bookable times of a venue's open slots and the spots held on them (La
 * Huella, 10 Dec; board D7). A participant picks a day and one time; a free
 * time holds a spot at once and shows in Plan. A paid or pay what you want
 * time goes through the event checkout (server/slotCheckout.ts); its row here
 * points at the event booking, whose status decides whether the spot counts.
 *
 * With a minimum group (Tim, 11 Dec) a free time is reserved as usual; when
 * the minimum is reached everyone is told it goes ahead, and when it is not
 * reached by the deadline the bookings are cancelled (slotGroups.ts).
 */

function signedInId(req: any): string | null {
  return req.user?.claims?.sub || req.user?.id || null;
}

/** Today and the clock in Barcelona, where the slots are: "YYYY-MM-DD", "HH:MM". */
export function cityNow(now: Date = new Date(), timeZone = DEFAULT_TIME_ZONE): { day: string; clock: string; at: Date } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(now).map((part) => [part.type, part.value]),
  );
  return { day: `${parts.year}-${parts.month}-${parts.day}`, clock: `${parts.hour}:${parts.minute}`, at: now };
}

// ── Stored columns of a slot ────────────────────────────────────────────────

type CatalogItem = { id?: unknown; name?: unknown; venuePrice?: unknown; active?: unknown };

/**
 * The add-ons a slot keeps: the chosen ids from the venue's own catalog, with
 * the catalog's name and counter price. An id the catalog no longer has keeps
 * what the slot had, so an old slot does not lose an extra it was opened with.
 */
export function slotAddonsFrom(ids: string[], catalog: unknown, previous: SlotAddon[] = []): SlotAddon[] {
  const items = (Array.isArray(catalog) ? catalog : []) as CatalogItem[];
  const out: SlotAddon[] = [];
  for (const id of Array.from(new Set(ids))) {
    const item = items.find((entry) => String(entry?.id) === id && entry?.active !== false);
    const price = Number(item?.venuePrice);
    if (item && String(item.name || "").trim() && Number.isFinite(price) && price > 0) {
      out.push({ id, name: String(item.name).trim().slice(0, 120), price: Math.round(price * 100) / 100, currency: "EUR" });
      continue;
    }
    const kept = previous.find((entry) => entry?.id === id);
    if (kept) out.push(kept);
  }
  return out;
}

/** The columns POST and PUT write from a checked slot input. */
export function slotColumns(input: OpenSlotInput, catalog: unknown, previous: SlotAddon[] = []) {
  return {
    title: input.title,
    weekdays: input.weekdays,
    startTime: input.startTime,
    endTime: input.endTime,
    spots: input.spots,
    pricePerPerson: input.pricePerPerson == null ? null : String(input.pricePerPerson),
    currency: input.currency,
    openTo: input.openTo,
    startsOn: input.startsOn,
    repeatWeeks: input.repeatWeeks,
    status: input.status,
    kind: input.kind,
    priceUnit: input.priceUnit,
    priceNote: input.priceNote,
    slotMinutes: input.slotMinutes,
    description: input.description,
    photoUrl: input.photoUrl,
    ticketType: input.ticketType,
    addons: slotAddonsFrom(input.addonIds, catalog, previous),
    minPeople: input.minPeople,
    minScope: input.minScope,
    walkInPrice: input.walkInPrice == null ? null : String(input.walkInPrice),
    refundPolicy: input.refundPolicy,
    refundHours: input.refundHours,
    houseRules: input.houseRules,
    bookingCutoffHours: input.bookingCutoffHours,
    repeatForever: input.repeatForever,
  };
}

/**
 * A stored slot as form input. PUT starts from this and lays the body over
 * it, so a save that does not send a field (a drag in the planner) keeps it.
 */
export function slotAsInput(slot: any) {
  return {
    venueId: slot.venueId,
    title: slot.title,
    weekdays: slot.weekdays,
    startTime: slot.startTime,
    endTime: slot.endTime,
    spots: slot.spots,
    pricePerPerson: slot.pricePerPerson == null ? null : Number(slot.pricePerPerson),
    currency: slot.currency || "EUR",
    openTo: slot.openTo,
    startsOn: slot.startsOn,
    repeatWeeks: slot.repeatWeeks,
    status: slot.status === "draft" ? "draft" : "published",
    kind: slot.kind || "slot",
    priceUnit: slot.priceUnit || "person",
    priceNote: slot.priceNote ?? null,
    slotMinutes: slot.slotMinutes ?? null,
    description: slot.description ?? null,
    photoUrl: slot.photoUrl ?? null,
    // Old slots say paid with no price: read them as they show, free.
    ticketType: slotTicketType(slot),
    addonIds: (Array.isArray(slot.addons) ? slot.addons : []).map((entry: SlotAddon) => entry.id),
    minPeople: slot.minPeople ?? null,
    minScope: slot.minScope === "day" ? "day" : "time",
    walkInPrice: slot.walkInPrice == null ? null : Number(slot.walkInPrice),
    refundPolicy: slot.refundPolicy === "flexible" ? "flexible" : "non_refundable",
    refundHours: slot.refundHours ?? null,
    houseRules: slot.houseRules ?? null,
    bookingCutoffHours: slot.bookingCutoffHours ?? null,
    repeatForever: !!slot.repeatForever,
  };
}

// ── Counting ────────────────────────────────────────────────────────────────

/**
 * A row whose spot counts: a free booking that is confirmed, or a paid one
 * whose event booking still holds a place (paid, or the card held for the
 * minimum). Use with a left join of bookings on booking_id.
 */
export function heldSpot() {
  return or(
    and(isNull(venueSlotBookings.bookingId), eq(venueSlotBookings.status, "confirmed")),
    and(
      isNotNull(venueSlotBookings.bookingId),
      isNull(bookings.cancelledAt),
      inArray(bookings.status, [...GROUP_COUNTED_STATUSES] as any),
    ),
  );
}

/**
 * People per slot and per slotTimeKey, from `fromDay` on: free bookings and
 * paid ones, cards held for a minimum included (the `booked` map of
 * GET /api/venue-open-slots).
 */
export async function bookedBySlot(slotIds: string[], fromDay: string, toDay?: string): Promise<Map<string, Record<string, number>>> {
  const out = new Map<string, Record<string, number>>();
  if (!slotIds.length) return out;
  const rows = await db
    .select({
      slotId: venueSlotBookings.slotId,
      day: venueSlotBookings.day,
      startTime: venueSlotBookings.startTime,
      people: sql<number>`coalesce(sum(${venueSlotBookings.people}), 0)::int`,
    })
    .from(venueSlotBookings)
    .leftJoin(bookings, eq(bookings.id, venueSlotBookings.bookingId))
    .where(and(
      inArray(venueSlotBookings.slotId, slotIds),
      heldSpot(),
      gte(venueSlotBookings.day, fromDay),
      toDay ? lte(venueSlotBookings.day, toDay) : undefined,
    ))
    .groupBy(venueSlotBookings.slotId, venueSlotBookings.day, venueSlotBookings.startTime);
  for (const row of rows) {
    const map = out.get(row.slotId) ?? {};
    map[slotTimeKey(String(row.day).slice(0, 10), row.startTime)] = Number(row.people) || 0;
    out.set(row.slotId, map);
  }
  return out;
}

/** Days the venue closed (a full day blocked, or busy in its own calendar). */
export async function blockedDays(venueId: string, from: string, to: string): Promise<Set<string>> {
  const rows = await db
    .select({ startDate: venueAvailability.startDate, endDate: venueAvailability.endDate })
    .from(venueAvailability)
    .where(and(
      eq(venueAvailability.venueId, venueId),
      eq(venueAvailability.status, "blocked"),
      lte(venueAvailability.startDate, new Date(`${to}T23:59:59Z`)),
      gte(venueAvailability.endDate, new Date(`${from}T00:00:00Z`)),
    ));
  const out = new Set<string>();
  for (const row of rows) {
    const start = new Date(row.startDate as any).toISOString().slice(0, 10);
    const end = new Date(row.endDate as any).toISOString().slice(0, 10);
    for (let day = start < from ? from : start; day <= end && day <= to; day = addDays(day, 1)) out.add(day);
  }
  return out;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A published slot of an approved venue that has not expired, with its venue. */
export async function liveSlot(slotId: string) {
  const [row] = await db
    .select({ slot: venueOpenSlots, venueName: venues.name, venueSlug: venues.slug, venueOwner: venues.createdBy, approved: venues.approved })
    .from(venueOpenSlots)
    .innerJoin(venues, eq(venueOpenSlots.venueId, venues.id))
    .where(eq(venueOpenSlots.id, slotId))
    .limit(1);
  if (!row || row.slot.status !== "published" || !row.approved || slotIsExpired(row.slot)) return null;
  return row;
}

/**
 * The bookable days and times of a slot from `from` for `days` days, with
 * spots left. The dates come from the one date helper: a weekly series with
 * no end date stops at its rolling window, a cancelled date is left out, a
 * changed date has its own times, spots and price (`pricePerPerson` per day).
 * A time that has started, or is inside the booking cut-off, can't be booked.
 */
export async function slotTimesFor(slot: any, from: string, days: number, now: { day: string; clock: string; at?: Date } = cityNow()) {
  const start = from < now.day ? now.day : from;
  const span = Math.max(1, Math.min(120, Math.floor(days) || 60));
  const last = addDays(start, span - 1);
  const [booked, blocked, exceptions] = await Promise.all([
    bookedBySlot([slot.id], start, last),
    blockedDays(slot.venueId, start, last),
    slotDateExceptions([slot.id], start, last),
  ]);
  const counts = booked.get(slot.id) ?? {};
  const moment = now.at ?? new Date();
  return slotDatesBetween(slot, start, last, { today: now.day, exceptions: exceptions.get(slot.id) ?? [] })
    .filter((entry) => !blocked.has(entry.day))
    .map(({ day, slot: date, status }) => ({
      day,
      changed: status === "changed",
      pricePerPerson: date.pricePerPerson == null ? null : Number(date.pricePerPerson),
      times: slotTimesWithSpots(date, day, counts)
        .filter((time) => slotTimeStillOpen(date, day, time.start, now))
        .map((time) => ({ ...time, ...minimumState(date, day, time.start, counts, moment) })),
    }))
    .filter((entry) => entry.times.length > 0);
}

/**
 * The slot as it is on one day (a changed date's own time, spots and price),
 * with the reason a time can't be booked, if it can't.
 */
export async function slotDateCheck(slot: any, day: string, start: string, now: { day: string; clock: string; at?: Date } = cityNow()) {
  const [exceptionsBySlot, blocked] = await Promise.all([
    slotDateExceptions([slot.id], day, day),
    DAY.test(day) ? blockedDays(slot.venueId, day, day) : Promise.resolve(new Set<string>()),
  ]);
  const exceptions: SlotDateException[] = exceptionsBySlot.get(slot.id) ?? [];
  // A day the venue closed can't be booked or paid for, like a cancelled date.
  const refusal = slotTimeRefusal(slot, day, start, { exceptions, now, blockedDays: blocked });
  const [date] = slotDatesBetween(slot, day, day, { today: now.day, exceptions });
  return { refusal, date: date?.slot ?? null };
}

/**
 * The minimum of one time, as the sheet shows it: how many are in, the
 * deadline, from when a paid time can be booked (its card is held until the
 * deadline, SLOT_HOLD_DAYS), and whether it is closed: the deadline passed and
 * the minimum was not reached.
 */
export function minimumState(slot: any, day: string, start: string, counts: Record<string, number>, now: Date = new Date()) {
  const progress = slotMinimumProgress(slot, counts, day, start);
  if (!progress) return { minimum: null, inSoFar: null, deadline: null, opensAt: null, closed: false };
  const deadline = slotMinimumDeadline(slot, day, start);
  const opensAt = slotBookingOpensAt(slot, day, start);
  return {
    minimum: progress.minimum,
    inSoFar: progress.count,
    deadline: deadline ? deadline.toISOString() : null,
    opensAt: opensAt && opensAt.getTime() > now.getTime() ? opensAt.toISOString() : null,
    closed: !progress.met && !!deadline && deadline.getTime() <= now.getTime(),
  };
}

const bookInputSchema = z.object({
  day: z.string().regex(DAY, "Pick a day"),
  startTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Pick a time"),
  people: z.coerce.number().int().min(1, "At least 1 person").max(50).optional().default(1),
  note: z.string().trim().max(500).optional().nullable(),
  addonIds: z.array(z.string().min(1).max(100)).max(20).optional().default([]),
});

/**
 * A free time with a minimum: the booking that reaches it tells everyone in
 * the group (and the venue) that it goes ahead. Said once per group.
 */
async function tellGoingAhead(row: { slot: any; venueName: string | null; venueOwner: string }, day: string, start: string, added: number) {
  const minimum = slotMinimum(row.slot);
  if (!minimum) return;
  const rows = await freeGroupRows(row.slot, day, start);
  const count = rows.reduce((sum, entry) => sum + (Number(entry.people) || 0), 0);
  // Only the booking that crossed the line sends it.
  if (count < minimum || count - added >= minimum) return;
  const perDay = slotMinScope(row.slot) === "day";
  const when = perDay ? formatSlotDay(day) : `${formatSlotDay(day)}, ${start}`;
  const groupKey = perDay ? `${day}|day` : slotTimeKey(day, start);
  await Promise.all([
    ...Array.from(new Set(rows.map((entry) => entry.userId))).map((userId) => storage.addUserNotice({
      userId,
      noticeKey: `slot-minimum-on:${row.slot.id}:${groupKey}:${userId}`,
      kind: "slot_booking",
      title: `It's on: ${row.slot.title}`,
      body: `${when} at ${row.venueName}: ${minimum} people are in, so it goes ahead.`,
      link: "/plan",
    })),
    storage.addUserNotice({
      userId: row.venueOwner,
      noticeKey: `slot-minimum-on:${row.slot.id}:${groupKey}:venue`,
      kind: "slot_booking",
      title: `Going ahead: ${row.slot.title}`,
      body: `${when}: the minimum of ${minimum} people is reached.`,
      link: "/venue-dashboard?tab=schedule",
    }),
  ]);
}

class BookingProblem extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export function registerSlotBookingRoutes(app: Express) {
  // The days and times of one slot, each with its own spots left. Public.
  app.get("/api/venue-open-slots/:id/times", async (req: any, res) => {
    try {
      const row = await liveSlot(req.params.id);
      if (!row) return res.status(404).json({ message: "This slot is no longer open" });
      const now = cityNow();
      const from = DAY.test(String(req.query?.from || "")) ? String(req.query.from) : now.day;
      const days = Number(req.query?.days) || 60;
      res.json({ slotId: row.slot.id, days: await slotTimesFor(row.slot, from, days, now) });
    } catch (error) {
      console.error("Error loading slot times:", error);
      res.status(500).json({ message: "Failed to load the times" });
    }
  });

  // Book one time of a free slot: holds the spot at once.
  app.post("/api/venue-open-slots/:id/book", isAuthenticated, async (req: any, res) => {
    try {
      const userId = signedInId(req);
      if (!userId) return res.status(401).json({ message: "Log in to book" });
      const parsed = bookInputSchema.safeParse(req.body ?? {});
      if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message || "Check your booking" });
      const input = parsed.data;
      const row = await liveSlot(req.params.id);
      if (!row) return res.status(404).json({ message: "This slot is no longer open" });
      if (row.venueOwner === userId) return res.status(400).json({ message: "This is your own slot" });
      if (!slotIsFree(row.slot)) {
        return res.status(409).json({ message: "This slot is paid. Book it with Pay to book." });
      }
      const now = cityNow();
      // A cancelled date, a time past the booking cut-off (points 122.2, 122.3).
      const check = await slotDateCheck(row.slot, input.day, input.startTime, now);
      if (check.refusal || !check.date) return res.status(409).json({ message: check.refusal || "That time can't be booked. Pick another one." });
      const spots = Number(check.date.spots) || 0;
      const available = await slotTimesFor(row.slot, input.day, 1, now);
      const time = available.find((entry) => entry.day === input.day)?.times.find((entry) => entry.start === input.startTime);
      if (!time) return res.status(409).json({ message: "That time can't be booked. Pick another one." });
      if (time.closed) {
        return res.status(409).json({ message: "Too few people booked this time by the deadline, so it is off. Pick another time." });
      }
      const addons = slotAddonsFrom(input.addonIds, [], (row.slot.addons ?? []) as SlotAddon[]);

      const result = await db.transaction(async (tx) => {
        // One booking at a time per slot, so two people can't take the last spot.
        await tx.execute(sql`SELECT id FROM venue_open_slots WHERE id = ${row.slot.id} FOR UPDATE`);
        // A date the venue cancelled takes no bookings (122.4).
        const [dateRow] = await tx
          .select({ status: venueOpenSlotDates.status })
          .from(venueOpenSlotDates)
          .where(and(eq(venueOpenSlotDates.slotId, row.slot.id), eq(venueOpenSlotDates.day, input.day)))
          .limit(1);
        if (dateRow?.status === "cancelled") throw new BookingProblem(409, SLOT_DATE_CANCELLED_MESSAGE);
        const [mine] = await tx
          .select()
          .from(venueSlotBookings)
          .where(and(
            eq(venueSlotBookings.slotId, row.slot.id),
            eq(venueSlotBookings.userId, userId),
            eq(venueSlotBookings.day, input.day),
            eq(venueSlotBookings.startTime, input.startTime),
            eq(venueSlotBookings.status, "confirmed"),
          ))
          .limit(1);
        if (mine) return { booking: mine, already: true };
        const [{ taken }] = await tx
          .select({ taken: sql<number>`coalesce(sum(${venueSlotBookings.people}), 0)::int` })
          .from(venueSlotBookings)
          .leftJoin(bookings, eq(bookings.id, venueSlotBookings.bookingId))
          .where(and(
            eq(venueSlotBookings.slotId, row.slot.id),
            eq(venueSlotBookings.day, input.day),
            eq(venueSlotBookings.startTime, input.startTime),
            heldSpot(),
          ));
        // The date's own spots: a changed date can have more or fewer.
        const left = Math.max(0, spots - (Number(taken) || 0));
        if (left <= 0) throw new BookingProblem(409, "This time is sold out. Pick another one.");
        if (input.people > left) throw new BookingProblem(409, `Only ${left} ${left === 1 ? "spot" : "spots"} left at this time`);
        const [booking] = await tx
          .insert(venueSlotBookings)
          .values({
            slotId: row.slot.id,
            venueId: row.slot.venueId,
            userId,
            day: input.day,
            startTime: time.start,
            endTime: time.end,
            people: input.people,
            note: input.note || null,
            addons,
          })
          .returning();
        return { booking, already: false };
      });

      if (!result.already) {
        const when = `${formatSlotDay(input.day)}, ${time.start} to ${time.end}`;
        const count = result.booking.people;
        // The bell for the venue and for the person. A notice never stops the booking.
        await Promise.all([
          storage.addUserNotice({
            userId: row.venueOwner,
            noticeKey: `slot-booking:${result.booking.id}:venue`,
            kind: "slot_booking",
            title: `New booking: ${row.slot.title}`,
            body: `${count} ${count === 1 ? "person" : "people"} on ${when}.`,
            link: "/venue-dashboard?tab=schedule",
          }),
          storage.addUserNotice({
            userId,
            noticeKey: `slot-booking:${result.booking.id}:guest`,
            kind: "slot_booking",
            title: `You're booked: ${row.slot.title}`,
            body: `${when} at ${row.venueName}.`,
            link: "/plan",
          }),
        ]).catch((error) => console.error("Slot booking notice failed:", error));
        await tellGoingAhead(row, input.day, time.start, result.booking.people)
          .catch((error) => console.error("Slot going-ahead notice failed:", error));
      }
      res.status(result.already ? 200 : 201).json({
        ...result.booking,
        already: result.already,
        title: row.slot.title,
        venueName: row.venueName,
        venueSlug: row.venueSlug,
      });
    } catch (error) {
      if (error instanceof BookingProblem) return res.status(error.status).json({ message: error.message });
      console.error("Error booking a slot time:", error);
      res.status(500).json({ message: "Failed to book that time" });
    }
  });

  // The person's own booked times, for Plan.
  app.get("/api/slot-bookings/mine", isAuthenticated, async (req: any, res) => {
    try {
      const userId = signedInId(req);
      if (!userId) return res.status(401).json({ message: "Unauthorized" });
      const rows = await db
        .select({
          booking: venueSlotBookings,
          title: venueOpenSlots.title,
          venueName: venues.name,
          venueSlug: venues.slug,
        })
        .from(venueSlotBookings)
        .innerJoin(venueOpenSlots, eq(venueSlotBookings.slotId, venueOpenSlots.id))
        .innerJoin(venues, eq(venueSlotBookings.venueId, venues.id))
        .where(and(
          eq(venueSlotBookings.userId, userId),
          eq(venueSlotBookings.status, "confirmed"),
          // A paid time is an event booking: it shows with the other bookings in Plan.
          isNull(venueSlotBookings.bookingId),
          gte(venueSlotBookings.day, addDays(cityNow().day, -1)),
        ))
        .orderBy(asc(venueSlotBookings.day), asc(venueSlotBookings.startTime))
        .limit(100);
      res.json(rows.map(({ booking, ...rest }) => ({ ...booking, ...rest })));
    } catch (error) {
      console.error("Error loading own slot bookings:", error);
      res.status(500).json({ message: "Failed to load your bookings" });
    }
  });

  // Cancel an own booked time: the spot opens again.
  app.post("/api/slot-bookings/:id/cancel", isAuthenticated, async (req: any, res) => {
    try {
      const userId = signedInId(req);
      if (!userId) return res.status(401).json({ message: "Unauthorized" });
      const [updated] = await db
        .update(venueSlotBookings)
        .set({ status: "cancelled", cancelledAt: new Date(), updatedAt: new Date() })
        .where(and(
          eq(venueSlotBookings.id, req.params.id),
          eq(venueSlotBookings.userId, userId),
          eq(venueSlotBookings.status, "confirmed"),
          // A paid time is cancelled as an event booking, with its refund rules.
          isNull(venueSlotBookings.bookingId),
        ))
        .returning();
      if (!updated) return res.status(404).json({ message: "Booking not found" });
      res.json(updated);
    } catch (error) {
      console.error("Error cancelling a slot booking:", error);
      res.status(500).json({ message: "Failed to cancel that booking" });
    }
  });
}
