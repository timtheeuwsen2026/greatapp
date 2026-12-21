/**
 * What a participant and a venue are told about one booking of a venue slot
 * (Tim, point 122.5 to 122.7 and 122.10 B).
 *
 * The booking confirmation and the reminder carry the house rules (the slot's
 * own, else the venue's) and the refund policy accepted at checkout, with the
 * date and time in the venue's city. The venue's new-booking email and its
 * guest list show the participant's full name and email: until the venue's
 * booking system is connected it adds these bookings to its own schedule by
 * hand. Its calendar feed is public by URL, so it only ever shows first name
 * and initial.
 */

import { liveCityByName } from "./cities";
import { DEFAULT_TIME_ZONE, formatInZone } from "./eventTime";
import { slotStartsAt } from "./venueOpenSlots";
import { slotPolicyText, slotRefundHoursOf, slotRefundPolicyOf, type SlotRefundPolicy } from "./slotRefundPolicy";

export type { SlotRefundPolicy };

/** The slot's house rules when it has its own, else the venue's. Null when neither has any. */
export function slotHouseRules(slotRules: string | null | undefined, venueRules: string | null | undefined): string | null {
  const own = String(slotRules ?? "").trim();
  if (own) return own;
  const venue = String(venueRules ?? "").trim();
  return venue || null;
}

/** The clock of the venue's city (Barcelona and Amsterdam are both on Central European Time). */
export function venueTimeZone(city: string | null | undefined): string {
  return liveCityByName(city)?.timeZone ?? DEFAULT_TIME_ZONE;
}

/** "Barcelona time", or null for a city that is not live. */
export function cityTimeLabel(city: string | null | undefined): string | null {
  const live = liveCityByName(city);
  return live ? `${live.name} time` : null;
}

/**
 * The policy a booking was sold under: the copy written on it at checkout. A
 * booking without a copy (made before policies existed) is non-refundable,
 * the same rule cancelling it follows (slotCancellationTerms), so an email
 * never promises a refund that cancelling would not give. Without a booking
 * at all, the slot's own policy.
 */
export function bookingRefundPolicy(
  booking: { refundPolicy?: string | null; refundHours?: number | null } | null | undefined,
  slot: { refundPolicy?: string | null; refundHours?: number | null } | null | undefined,
): { policy: SlotRefundPolicy; hours: number } {
  const source = booking ?? slot;
  const policy = slotRefundPolicyOf(source?.refundPolicy);
  const hours = policy === "flexible" ? slotRefundHoursOf(source?.refundHours) ?? 0 : 0;
  return { policy, hours };
}

/**
 * The refund policy in a participant's email: the policy as every other place
 * says it (@shared/slotRefundPolicy), then that a venue cancellation is
 * refunded.
 *   "Non-refundable: no refund if you cancel or don't show up. If the venue …"
 *   "Flexible: free cancellation until Thu 7 Jan, 18:00. After that, … If the venue …"
 */
export function slotRefundPolicyLine(opts: {
  policy: SlotRefundPolicy;
  hours: number;
  day: string;
  startTime: string;
  city?: string | null;
}): string {
  const venueCancels = "If the venue cancels this date, you get a full refund automatically.";
  const zone = venueTimeZone(opts.city);
  const flexible = opts.policy === "flexible";
  const text = slotPolicyText(
    { refundPolicy: flexible ? "flexible" : "non_refundable", refundHours: flexible ? Math.max(0, Math.floor(Number(opts.hours) || 0)) : null },
    slotStartsAt(opts.day, opts.startTime, zone),
    zone,
  );
  return `${text} ${venueCancels}`;
}

/** "Thu 8 Jan 2027, 18:00 – 19:00": a slot time in its city, end on the same day or the next. */
export function formatSlotWhen(day: string, startTime: string, endTime: string | null | undefined, city?: string | null): string {
  const zone = venueTimeZone(city);
  const start = slotStartsAt(day, startTime, zone);
  const startText = formatInZone(start, zone);
  if (!endTime) return startText;
  return `${startText} – ${endTime}`;
}

/** "Thu 8 Jan, 18:00": the short form for a subject line. */
export function formatSlotWhenShort(day: string, startTime: string, city?: string | null): string {
  const zone = venueTimeZone(city);
  return formatInZone(slotStartsAt(day, startTime, zone), zone, { year: false });
}

/** Full name for the venue's own list and email: "Ana García", else the email's name, else "Guest". */
export function guestFullName(person: { firstName?: string | null; lastName?: string | null; email?: string | null } | null | undefined): string {
  const name = [person?.firstName, person?.lastName].map((part) => String(part ?? "").trim()).filter(Boolean).join(" ");
  if (name) return name;
  const local = String(person?.email ?? "").split("@")[0]?.trim();
  return local || "Guest";
}

/** "Ana G." for the calendar feed, which anyone holding its link can read. */
export function guestShortName(person: { firstName?: string | null; lastName?: string | null } | null | undefined): string {
  const first = String(person?.firstName ?? "").trim();
  // The first letter of the last name, past any bracket or quote.
  const initial = (Array.from(String(person?.lastName ?? "")).find((char) => char.toLowerCase() !== char.toUpperCase()) ?? "").toUpperCase();
  if (!first) return initial ? `${initial}.` : "Guest";
  return initial ? `${first} ${initial}.` : first;
}

/**
 * Where a guest stands, for the venue:
 *   booked             – holds a spot (paid, or a card held for a minimum group)
 *   cancelled_kept     – cancelled by the participant without a refund (122.4)
 *   cancelled_refunded – cancelled and refunded (by the policy, or the venue cancelled)
 *   cancelled          – a free spot given back
 */
export type SlotGuestStatus = "booked" | "cancelled_kept" | "cancelled_refunded" | "cancelled";

const HOLDS_SPOT = new Set(["pending", "deposit_authorized", "deposit_paid", "confirmed", "fully_paid"]);

/** The status of a paid slot booking (a booking of the time's hidden event). Null for a failed payment. */
export function paidGuestStatus(booking: {
  status?: string | null;
  cancelledAt?: Date | string | null;
  keepPaymentOnCancel?: boolean | null;
  amount?: string | number | null;
}): SlotGuestStatus | null {
  const status = String(booking.status || "");
  if (status === "failed") return null;
  if (!booking.cancelledAt && HOLDS_SPOT.has(status)) return "booked";
  if (status === "refunded") return "cancelled_refunded";
  if (booking.keepPaymentOnCancel) return "cancelled_kept";
  return Number(booking.amount) > 0 ? "cancelled_refunded" : "cancelled";
}

export const SLOT_GUEST_STATUS_LABEL: Record<SlotGuestStatus, string> = {
  booked: "Booked",
  cancelled_kept: "Cancelled, no refund",
  cancelled_refunded: "Cancelled, refunded",
  cancelled: "Cancelled",
};

/** Attendance as stored on a booking: unknown, attended (checked in) or no_show. */
export type SlotAttendance = "unknown" | "attended" | "no_show";

/** Check-in opens this long before a slot time starts: people arrive a little early. */
export const SLOT_CHECK_IN_EARLY_MINUTES = 60;

/**
 * From when a guest of one slot time can be checked in, and marked a no-show
 * (122.7): check-in an hour before the start, a no-show only once it has
 * started. The day and start are the time's own, so a date the venue moved
 * goes by its new time.
 */
export function slotAttendanceWindow(day: string, startTime: string, timeZone: string = DEFAULT_TIME_ZONE): { checkInFrom: Date; noShowFrom: Date } {
  const start = slotStartsAt(day, startTime, timeZone);
  return { checkInFrom: new Date(start.getTime() - SLOT_CHECK_IN_EARLY_MINUTES * 60 * 1000), noShowFrom: start };
}

/** Why a guest can't be marked like this yet, or null. Undoing a mark is always allowed. */
export function slotAttendanceRefusal(
  status: string,
  window: { checkInFrom: Date; noShowFrom: Date },
  now: Date = new Date(),
): string | null {
  if (status === "attended" && now.getTime() < window.checkInFrom.getTime()) {
    return "Check-in opens 1 hour before the start.";
  }
  if (status === "no_show" && now.getTime() < window.noShowFrom.getTime()) {
    return "A no-show can be marked once the class has started.";
  }
  return null;
}

export type SlotGuestCounts = { booked: number; checkedIn: number; noShow: number };

/** People booked, checked in and no-show over the guests that still hold a spot. */
export function slotGuestCounts(guests: Array<{ status: SlotGuestStatus; people: number; attendance: SlotAttendance | null }>): SlotGuestCounts {
  const live = guests.filter((guest) => guest.status === "booked");
  const sum = (rows: typeof live) => rows.reduce((total, guest) => total + Math.max(0, Number(guest.people) || 0), 0);
  return {
    booked: sum(live),
    checkedIn: sum(live.filter((guest) => guest.attendance === "attended")),
    noShow: sum(live.filter((guest) => guest.attendance === "no_show")),
  };
}

/** One date of a slot opened in the venue's Schedule, where it can be changed or cancelled. */
export function slotSchedulePath(slotId: string, day: string): string {
  return `/venue-dashboard?${new URLSearchParams({ tab: "schedule", slot: slotId, day }).toString()}`;
}

/** The venue's guest list for one date of a slot, in the dashboard. */
export function slotGuestListPath(slotId: string, day: string, startTime?: string | null): string {
  const params = new URLSearchParams({ tab: "schedule", day });
  if (startTime) params.set("time", startTime);
  return `/venue-dashboard/slots/${encodeURIComponent(slotId)}/guests?${params.toString()}`;
}
