import { eq } from "drizzle-orm";
import { venueOpenSlots, venues } from "@shared/schema";
import { DEFAULT_TIME_ZONE } from "@shared/eventTime";
import {
  formatSlotDay,
  slotCutoffHours,
  slotCutoffLine,
  slotDatesBetween,
  slotStartsAt,
  slotTimes,
  type SlotDateException,
  type SlotSeries,
} from "@shared/venueOpenSlots";
import { db } from "./db";

/**
 * Slots only on approved venues (Tim, 10 Dec). Events and the swipe cards
 * only list slots of approved venues, so a slot saved on a venue that is
 * waiting for approval, was not approved or was removed showed in the
 * venue's Schedule and nowhere else. The venue now hears why at once.
 */

export const VENUE_WAITING_MESSAGE = "Your venue is waiting for approval. You can open slots once it is approved.";
export const VENUE_NOT_APPROVED_MESSAGE =
  "This venue is not approved, so its slots can't show in Events. Pick your approved venue, or edit this one and send it for review again.";
export const VENUE_REMOVED_MESSAGE = "This venue was removed. Pick another venue to open slots.";

/** Why slots can't be opened on this venue, or null when they can. */
export function slotVenueRefusal(venue: { approved?: boolean | null; status?: string | null; archivedAt?: Date | string | null }): string | null {
  if (venue.archivedAt || venue.status === "archived") return VENUE_REMOVED_MESSAGE;
  // The same test as the public slot list (currentSlots): approved.
  if (venue.approved === true) return null;
  if (venue.status === "rejected") return VENUE_NOT_APPROVED_MESSAGE;
  return VENUE_WAITING_MESSAGE;
}

/**
 * For POST /api/venue-open-slots (venue from the body) and PUT
 * /api/venue-open-slots/:id (venue of the slot). Answers 409 and returns true
 * when the venue is not approved. An unknown venue or slot is left to the
 * handler, which answers 404.
 */
export async function refuseSlotOnUnapprovedVenue(req: any, res: any): Promise<boolean> {
  const fields = { approved: venues.approved, status: venues.status, archivedAt: venues.archivedAt };
  let venue: { approved: boolean | null; status: string | null; archivedAt: Date | null } | undefined;
  if (req.params?.id) {
    [venue] = await db
      .select(fields)
      .from(venueOpenSlots)
      .innerJoin(venues, eq(venueOpenSlots.venueId, venues.id))
      .where(eq(venueOpenSlots.id, String(req.params.id)))
      .limit(1);
  } else if (req.body?.venueId) {
    [venue] = await db.select(fields).from(venues).where(eq(venues.id, String(req.body.venueId))).limit(1);
  }
  const refusal = venue ? slotVenueRefusal(venue) : null;
  if (!refusal) return false;
  res.status(409).json({ message: refusal });
  return true;
}

// ── Booking a time (points 122.2 and 122.3) ─────────────────────────────────

type CityNow = { day: string; clock: string; at?: Date };

/**
 * Whether a time can still be booked: it has not started, and it starts more
 * than the slot's booking cut-off from now ("no bookings in the last 2 hours").
 * `now` is Barcelona's day and clock (cityNow), where the slots are.
 */
export function slotTimeStillOpen(
  slot: { bookingCutoffHours?: number | null },
  day: string,
  start: string,
  now: CityNow,
  timeZone: string = DEFAULT_TIME_ZONE,
): boolean {
  if (day < now.day || (day === now.day && start <= now.clock)) return false;
  const cutoff = slotCutoffHours(slot);
  if (!cutoff) return true;
  const at = now.at ?? new Date();
  return slotStartsAt(day, start, timeZone).getTime() - cutoff * 60 * 60 * 1000 > at.getTime();
}

/**
 * Why one time of a slot can't be booked now, in the participant's words, or
 * null when it can. Checked wherever a time is booked or paid: free booking,
 * the start of a paid checkout, and the payment itself.
 *
 * The date comes from the one date helper (slotDatesBetween): a day outside
 * the slot's weeks or its rolling window has no date, a cancelled date can't
 * be booked, a changed date has its own times. `blockedDays`: the days the
 * venue closed, which can't be booked either.
 */
export function slotTimeRefusal(
  slot: SlotSeries & { startTime: string; endTime: string; slotMinutes?: number | null; bookingCutoffHours?: number | null },
  day: string,
  start: string,
  options: { exceptions?: SlotDateException[] | null; now: CityNow; blockedDays?: ReadonlySet<string> | null },
): string | null {
  const [date] = slotDatesBetween(slot, day, day, { today: options.now.day, exceptions: options.exceptions, includeCancelled: true });
  if (!date || day < options.now.day) return "That day can't be booked. Pick another one.";
  if (date.status === "cancelled") return `The venue cancelled ${formatSlotDay(day)}. Pick another date.`;
  // A whole day the venue closed (Full day blocked, or busy in its own calendar).
  if (options.blockedDays?.has(day)) return `The venue is closed on ${formatSlotDay(day)}. Pick another date.`;
  if (!slotTimes(date.slot).some((time) => time.start === start)) return "That time can't be booked. Pick another one.";
  if (day === options.now.day && start <= options.now.clock) return "That time has started. Pick another one.";
  if (!slotTimeStillOpen(date.slot, day, start, options.now)) {
    return `${slotCutoffLine(date.slot) ?? "Bookings for this time are closed"}. Pick another time.`;
  }
  return null;
}
