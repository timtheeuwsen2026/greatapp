import type { Express } from "express";
import { and, eq, gte, inArray, isNull, lte, ne } from "drizzle-orm";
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
import { addDays, formatSlotDay, slotStartsAt } from "@shared/venueOpenSlots";
import { orderAddons } from "@shared/eventOrders";
import {
  SLOT_GUEST_STATUS_LABEL,
  guestFullName,
  guestShortName,
  paidGuestStatus,
  slotAttendanceRefusal,
  slotAttendanceWindow,
  slotGuestCounts,
  slotGuestListPath,
  slotHouseRules,
  venueTimeZone,
  type SlotAttendance,
  type SlotGuestStatus,
} from "@shared/slotBookingNotes";
import type { IcalExportEvent } from "./ical";
import { isAuthenticated } from "./supabaseAuth";
import { cityNow } from "./slotBookings";

/**
 * The venue's guests of its slots (Tim, 122.6, 122.7 and 122.10 B).
 *
 * One list per slot date: who booked each time (full name and email, as the
 * venue copies these into its own system by hand), people, add-ons, what they
 * paid and where the booking stands, with check-in and no-show. A paid time is
 * the booking of its hidden event (server/slotCheckout.ts), so check-in uses
 * the event's own attendance and QR scan; a free time is a row of
 * venue_slot_bookings and has no check-in.
 *
 * The same rows make the venue's calendar feed: one timed entry per slot time
 * with at least one booking.
 */

export type SlotGuestRow = {
  slotId: string;
  slotTitle: string;
  day: string;
  startTime: string;
  endTime: string;
  /** The hidden event of a paid time; null for a free spot. */
  experienceId: string | null;
  /** The event booking of a paid time (attendance lives there); null for a free spot. */
  bookingId: string | null;
  /** The free spot's own row; null for a paid time. */
  slotBookingId: string | null;
  userId: string;
  person: { firstName: string | null; lastName: string | null; email: string | null };
  people: number;
  status: SlotGuestStatus;
  /** Null for a free spot: nothing to check in against. */
  attendance: SlotAttendance | null;
  ticketName: string | null;
  addons: Array<{ name: string; quantity: number }>;
  amount: number;
  test: boolean;
  bookedAt: Date | null;
  /** The last change that matters to a calendar: booked or cancelled. */
  changedAt: Date | null;
};

type RowFilter = { venueId?: string; slotId?: string; day?: string; fromDay?: string; toDay?: string };

const asDate = (value: unknown): Date | null => {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value as any);
  return Number.isNaN(date.getTime()) ? null : date;
};

const latest = (...values: Array<Date | null>): Date | null =>
  values.reduce<Date | null>((best, value) => (value && (!best || value > best) ? value : best), null);

const attendanceOf = (value: unknown): SlotAttendance =>
  value === "attended" || value === "no_show" ? value : "unknown";

/** Every booking of a venue's slots (paid and free), filtered by venue, slot and days. */
export async function loadSlotGuestRows(filter: RowFilter): Promise<SlotGuestRow[]> {
  const paid = await db
    .select({
      link: venueSlotEvents,
      slotTitle: venueOpenSlots.title,
      slotEnd: venueOpenSlots.endTime,
      endTime: experiences.endTime,
      booking: bookings,
    })
    .from(venueSlotEvents)
    .innerJoin(venueOpenSlots, eq(venueOpenSlots.id, venueSlotEvents.slotId))
    .innerJoin(experiences, eq(experiences.id, venueSlotEvents.experienceId))
    .innerJoin(bookings, eq(bookings.experienceId, venueSlotEvents.experienceId))
    .where(and(
      filter.venueId ? eq(venueOpenSlots.venueId, filter.venueId) : undefined,
      filter.slotId ? eq(venueSlotEvents.slotId, filter.slotId) : undefined,
      filter.day ? eq(venueSlotEvents.day, filter.day) : undefined,
      filter.fromDay ? gte(venueSlotEvents.day, filter.fromDay) : undefined,
      filter.toDay ? lte(venueSlotEvents.day, filter.toDay) : undefined,
      ne(bookings.status, "failed"),
    ));

  const free = await db
    .select({ row: venueSlotBookings, slotTitle: venueOpenSlots.title })
    .from(venueSlotBookings)
    .innerJoin(venueOpenSlots, eq(venueOpenSlots.id, venueSlotBookings.slotId))
    .where(and(
      // A paid time's row points at its event booking, read above.
      isNull(venueSlotBookings.bookingId),
      filter.venueId ? eq(venueSlotBookings.venueId, filter.venueId) : undefined,
      filter.slotId ? eq(venueSlotBookings.slotId, filter.slotId) : undefined,
      filter.day ? eq(venueSlotBookings.day, filter.day) : undefined,
      filter.fromDay ? gte(venueSlotBookings.day, filter.fromDay) : undefined,
      filter.toDay ? lte(venueSlotBookings.day, filter.toDay) : undefined,
    ));

  const userIds = Array.from(new Set([
    ...paid.map(({ booking }) => booking.userId),
    ...free.map(({ row }) => row.userId),
  ].filter(Boolean)));
  const people = new Map<string, SlotGuestRow["person"]>();
  if (userIds.length) {
    const found = await db
      .select({ id: users.id, firstName: users.firstName, lastName: users.lastName, email: users.email })
      .from(users)
      .where(inArray(users.id, userIds));
    for (const user of found) people.set(user.id, { firstName: user.firstName ?? null, lastName: user.lastName ?? null, email: user.email ?? null });
  }
  const personOf = (id: string) => people.get(id) ?? { firstName: null, lastName: null, email: null };

  const rows: SlotGuestRow[] = [];
  for (const { link, slotTitle, slotEnd, endTime, booking } of paid) {
    const status = paidGuestStatus(booking as any);
    if (!status) continue;
    const bookedAt = asDate(booking.createdAt ?? booking.bookingDate);
    rows.push({
      slotId: link.slotId,
      slotTitle,
      day: String(link.day).slice(0, 10),
      startTime: link.startTime,
      endTime: endTime || slotEnd,
      experienceId: link.experienceId,
      bookingId: booking.id,
      slotBookingId: null,
      userId: booking.userId,
      person: personOf(booking.userId),
      people: Math.max(1, Number(booking.ticketQuantity) || 1),
      status,
      attendance: attendanceOf(booking.attendanceStatus),
      ticketName: booking.ticketName ?? null,
      addons: orderAddons(booking as any).map((addon) => ({ name: addon.name, quantity: addon.quantity })),
      amount: Math.round((Number(booking.amount) || 0) * 100) / 100,
      test: !!booking.testPayment,
      bookedAt,
      changedAt: latest(bookedAt, asDate(booking.cancelledAt)),
    });
  }
  for (const { row, slotTitle } of free) {
    const status: SlotGuestStatus = row.status === "confirmed" ? "booked" : "cancelled";
    rows.push({
      slotId: row.slotId,
      slotTitle,
      day: String(row.day).slice(0, 10),
      startTime: row.startTime,
      endTime: row.endTime,
      experienceId: null,
      bookingId: null,
      slotBookingId: row.id,
      userId: row.userId,
      person: personOf(row.userId),
      people: Math.max(1, Number(row.people) || 1),
      status,
      attendance: null,
      ticketName: null,
      addons: (Array.isArray(row.addons) ? row.addons : []).map((addon: any) => ({ name: String(addon?.name || "Add-on"), quantity: 1 })),
      amount: 0,
      test: false,
      bookedAt: asDate(row.createdAt),
      changedAt: latest(asDate(row.createdAt), asDate(row.cancelledAt), asDate(row.updatedAt)),
    });
  }
  return rows;
}

/**
 * Whether this account owns the venue of a slot time's hidden event. Only
 * hidden events of slots answer yes: an organiser's event at the venue stays
 * the organiser's to check in.
 */
export async function venueOwnsSlotEvent(userId: string | null | undefined, experienceId: string | null | undefined): Promise<boolean> {
  if (!userId || !experienceId) return false;
  const [row] = await db
    .select({ owner: venues.createdBy })
    .from(venueSlotEvents)
    .innerJoin(venueOpenSlots, eq(venueOpenSlots.id, venueSlotEvents.slotId))
    .innerJoin(venues, eq(venues.id, venueOpenSlots.venueId))
    .where(eq(venueSlotEvents.experienceId, experienceId))
    .limit(1);
  return !!row?.owner && row.owner === userId;
}

/**
 * Why a guest of a slot time can't be marked attended or no-show yet (122.7),
 * or null; null for any other event. A no-show marked days early let the
 * guest cancel afterwards and be refunded. Goes by the time's own day and
 * start (the link moves with an edited date), in the venue's city.
 */
export async function slotAttendanceRefusalFor(experienceId: string, status: string, now: Date = new Date()): Promise<string | null> {
  if (status !== "attended" && status !== "no_show") return null;
  const [row] = await db
    .select({ day: venueSlotEvents.day, startTime: venueSlotEvents.startTime, city: venues.city })
    .from(venueSlotEvents)
    .innerJoin(venueOpenSlots, eq(venueOpenSlots.id, venueSlotEvents.slotId))
    .innerJoin(venues, eq(venues.id, venueOpenSlots.venueId))
    .where(eq(venueSlotEvents.experienceId, experienceId))
    .limit(1);
  if (!row) return null;
  return slotAttendanceRefusal(status, slotAttendanceWindow(String(row.day).slice(0, 10), row.startTime, venueTimeZone(row.city)), now);
}

/** Days of these slots the venue cancelled (venue_open_slot_dates), as "slotId|YYYY-MM-DD". */
export async function cancelledSlotDays(slotIds: string[], fromDay?: string): Promise<Map<string, Date | null>> {
  const out = new Map<string, Date | null>();
  if (!slotIds.length) return out;
  const rows = await db
    .select({
      slotId: venueOpenSlotDates.slotId,
      day: venueOpenSlotDates.day,
      cancelledAt: venueOpenSlotDates.cancelledAt,
      updatedAt: venueOpenSlotDates.updatedAt,
    })
    .from(venueOpenSlotDates)
    .where(and(
      inArray(venueOpenSlotDates.slotId, slotIds),
      eq(venueOpenSlotDates.status, "cancelled"),
      fromDay ? gte(venueOpenSlotDates.day, fromDay) : undefined,
    ));
  for (const row of rows) out.set(`${row.slotId}|${String(row.day).slice(0, 10)}`, latest(asDate(row.cancelledAt), asDate(row.updatedAt)));
  return out;
}

// ── The guest list ──────────────────────────────────────────────────────────

export type SlotGuestJson = {
  id: string;
  bookingId: string | null;
  name: string;
  email: string | null;
  people: number;
  ticketName: string | null;
  addons: string;
  amount: number;
  status: SlotGuestStatus;
  statusLabel: string;
  attendance: SlotAttendance | null;
  test: boolean;
  bookedAt: string | null;
};

export type SlotGuestTime = {
  startTime: string;
  endTime: string;
  experienceId: string | null;
  checkInPath: string | null;
  counts: ReturnType<typeof slotGuestCounts>;
  guests: SlotGuestJson[];
};

const STATUS_ORDER: Record<SlotGuestStatus, number> = { booked: 0, cancelled_kept: 1, cancelled_refunded: 2, cancelled: 3 };

/** The rows of one slot date grouped by time, booked people first, each by booking time. */
export function slotGuestTimes(rows: SlotGuestRow[]): SlotGuestTime[] {
  const byTime = new Map<string, SlotGuestRow[]>();
  for (const row of rows) byTime.set(row.startTime, [...(byTime.get(row.startTime) ?? []), row]);
  return Array.from(byTime.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([startTime, group]) => {
      const sorted = [...group].sort((a, b) =>
        STATUS_ORDER[a.status] - STATUS_ORDER[b.status]
        || (a.bookedAt?.getTime() ?? 0) - (b.bookedAt?.getTime() ?? 0));
      const experienceId = group.find((row) => row.experienceId)?.experienceId ?? null;
      return {
        startTime,
        endTime: group[0].endTime,
        experienceId,
        checkInPath: experienceId ? `/events/${experienceId}/check-in` : null,
        counts: slotGuestCounts(group),
        guests: sorted.map((row) => ({
          id: row.bookingId ?? row.slotBookingId ?? `${row.userId}-${startTime}`,
          bookingId: row.bookingId,
          name: guestFullName(row.person),
          email: row.person.email,
          people: row.people,
          ticketName: row.ticketName,
          addons: row.addons.map((addon) => `${addon.name} × ${addon.quantity}`).join(", "),
          amount: row.amount,
          status: row.status,
          statusLabel: SLOT_GUEST_STATUS_LABEL[row.status],
          attendance: row.attendance,
          test: row.test,
          bookedAt: row.bookedAt ? row.bookedAt.toISOString() : null,
        })),
      };
    });
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function signedInId(req: any): string | null {
  return req.user?.claims?.sub || req.user?.id || null;
}

export function registerSlotGuestRoutes(app: Express, deps: { isAdmin: (req: any) => Promise<boolean> }) {
  /**
   * The guest list of one slot date, for the venue (122.7): every time of
   * that day with its guests, counts, and the check-in page of each paid
   * time. The venue that owns the slot, or an admin.
   */
  app.get("/api/venue-open-slots/:id/guests", isAuthenticated, async (req: any, res) => {
    try {
      const userId = signedInId(req);
      if (!userId) return res.status(401).json({ message: "Unauthorized" });
      const day = String(req.query?.day || "");
      if (!DAY.test(day)) return res.status(400).json({ message: "Pick a date" });
      const [row] = await db
        .select({ slot: venueOpenSlots, venue: { id: venues.id, name: venues.name, city: venues.city, createdBy: venues.createdBy, houseRules: venues.houseRules } })
        .from(venueOpenSlots)
        .innerJoin(venues, eq(venues.id, venueOpenSlots.venueId))
        .where(eq(venueOpenSlots.id, req.params.id))
        .limit(1);
      if (!row) return res.status(404).json({ message: "Slot not found" });
      if (row.venue.createdBy !== userId && !(await deps.isAdmin(req))) {
        return res.status(403).json({ message: "Only the venue can see this guest list" });
      }
      const { slot, venue } = row;
      const rows = await loadSlotGuestRows({ slotId: slot.id, day });
      const times = slotGuestTimes(rows);
      const cancelled = await cancelledSlotDays([slot.id]);

      // Nearby dates that have bookings, to step between them.
      const nearby = await loadSlotGuestRows({ slotId: slot.id, fromDay: addDays(day, -42), toDay: addDays(day, 90) });
      const perDay = new Map<string, number>();
      for (const guest of nearby) {
        if (guest.status === "booked") perDay.set(guest.day, (perDay.get(guest.day) ?? 0) + guest.people);
        else if (!perDay.has(guest.day)) perDay.set(guest.day, 0);
      }

      res.json({
        slot: {
          id: slot.id,
          title: slot.title,
          startTime: slot.startTime,
          endTime: slot.endTime,
          spots: slot.spots,
          refundPolicy: slot.refundPolicy,
          refundHours: slot.refundHours,
          houseRules: slotHouseRules(slot.houseRules, venue.houseRules),
        },
        venue: { id: venue.id, name: venue.name, city: venue.city },
        day,
        dayLabel: formatSlotDay(day),
        cancelled: cancelled.has(`${slot.id}|${day}`),
        // When each time's guests can be checked in and marked no-show.
        times: times.map((time) => {
          const window = slotAttendanceWindow(day, time.startTime, venueTimeZone(venue.city));
          return { ...time, checkInFrom: window.checkInFrom.toISOString(), noShowFrom: window.noShowFrom.toISOString() };
        }),
        counts: slotGuestCounts(rows),
        dates: Array.from(perDay.entries()).sort(([a], [b]) => a.localeCompare(b)).map(([date, booked]) => ({ day: date, label: formatSlotDay(date), booked })),
      });
    } catch (error) {
      console.error("Error loading a slot guest list:", error);
      res.status(500).json({ message: "Failed to load the guest list" });
    }
  });
}

// ── The calendar feed ───────────────────────────────────────────────────────

/** How far back the feed keeps slot times, so a calendar does not drop yesterday's class. */
export const SLOT_FEED_PAST_DAYS = 31;

/**
 * One timed calendar entry per slot time with bookings (122.10 B):
 *   - at least one booking holds a spot: "Strength · 3 booked", confirmed;
 *   - the venue cancelled the date, or every booking was cancelled: cancelled,
 *     so a subscribed calendar strikes or drops what it showed.
 * The UID is the slot, date and time, so a calendar updates the entry instead
 * of adding a second one. The feed's URL is its only password: guests show as
 * first name and initial, never with an email.
 */
export function slotIcalEvents(
  rows: SlotGuestRow[],
  options: {
    city?: string | null;
    location?: string | null;
    appBaseUrl: string;
    /** "slotId|YYYY-MM-DD" of dates the venue cancelled, with when. */
    cancelledDays?: Map<string, Date | null>;
  },
): IcalExportEvent[] {
  const zone = venueTimeZone(options.city);
  const groups = new Map<string, SlotGuestRow[]>();
  for (const row of rows) {
    const key = `${row.slotId}|${row.day}|${row.startTime}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const events: IcalExportEvent[] = [];
  for (const [, group] of Array.from(groups.entries()).sort(([a], [b]) => a.localeCompare(b))) {
    const { slotId, slotTitle, day, startTime, endTime } = group[0];
    const live = group.filter((row) => row.status === "booked");
    const people = live.reduce((sum, row) => sum + row.people, 0);
    const dayKey = `${slotId}|${day}`;
    const dateCancelled = options.cancelledDays?.has(dayKey) ?? false;
    const cancelled = dateCancelled || people === 0;
    const start = slotStartsAt(day, startTime, zone);
    let end = endTime ? slotStartsAt(day, endTime, zone) : new Date(start.getTime() + 60 * 60 * 1000);
    if (end.getTime() <= start.getTime()) end = new Date(end.getTime() + 24 * 60 * 60 * 1000);
    const guests = live.map((row) => `${guestShortName(row.person)}${row.people > 1 ? ` (${row.people})` : ""}${row.test ? " (test)" : ""}`);
    const listUrl = `${options.appBaseUrl.replace(/\/$/, "")}${slotGuestListPath(slotId, day, startTime)}`;
    const summary = dateCancelled
      ? `Cancelled: ${slotTitle}`
      : cancelled
        ? `${slotTitle} · no bookings left`
        : `${slotTitle} · ${people} booked`;
    const description = [
      cancelled
        ? dateCancelled ? "You cancelled this date on Great. Everyone booked is refunded automatically." : "Every booking of this time was cancelled."
        : `Booked on Great.: ${guests.join(", ")}`,
      `Guest list: ${listUrl}`,
    ].join("\n");
    events.push({
      uid: `slot-${slotId}-${day}-${startTime.replace(":", "")}@greatexperiences.ai`,
      start,
      end,
      timed: true,
      summary,
      description,
      location: options.location || null,
      url: listUrl,
      status: cancelled ? "CANCELLED" : "CONFIRMED",
      transparent: true,
      stamp: latest(...group.map((row) => row.changedAt), options.cancelledDays?.get(dayKey) ?? null),
    });
  }
  return events;
}

/** The venue's slot times for its calendar feed, from a month back on. */
export async function venueSlotIcalEvents(
  venue: { id: string; city?: string | null; location?: string | null; name?: string | null },
  appBaseUrl: string,
  now: Date = new Date(),
): Promise<IcalExportEvent[]> {
  const fromDay = addDays(cityNow(now, venueTimeZone(venue.city)).day, -SLOT_FEED_PAST_DAYS);
  const rows = await loadSlotGuestRows({ venueId: venue.id, fromDay });
  if (!rows.length) return [];
  const cancelledDays = await cancelledSlotDays(Array.from(new Set(rows.map((row) => row.slotId))), fromDay);
  return slotIcalEvents(rows, {
    city: venue.city,
    location: [venue.name, venue.location].filter(Boolean).join(", ") || null,
    appBaseUrl,
    cancelledDays,
  });
}

