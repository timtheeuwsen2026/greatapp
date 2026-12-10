import { DEFAULT_TIME_ZONE, formatInZone } from "./eventTime";
import { sumBookingTicketQuantity } from "./ticketDeduction";
// Who counts towards a minimum group.
//
// Every paid booking is now charged at checkout, so a place in the group is a
// booking that is paid (`fully_paid`, `deposit_paid`, `confirmed`) as well as
// one still settling (`pending`, `deposit_authorized`). Counting only
// `confirmed` and `pending`, as the checkout did when cards were held, would
// leave every immediately-charged ticket out of the group.

export const GROUP_COUNTED_STATUSES = ["pending", "deposit_authorized", "deposit_paid", "confirmed", "fully_paid"] as const;
export const PAID_BOOKING_STATUSES = ["deposit_paid", "confirmed", "fully_paid"] as const;

type CountedBooking = { status?: string | null; cancelledAt?: Date | string | null; testPayment?: boolean | null };

/**
 * A booking that still holds a place: not cancelled, paid or settling. Test
 * bookings are included, because their money still has to go back when an
 * event is cancelled. For "is the minimum reached?" use countsTowardsMinimum.
 */
export function countsTowardsGroup(booking: CountedBooking): boolean {
  return !booking.cancelledAt && (GROUP_COUNTED_STATUSES as readonly string[]).includes(String(booking.status));
}

/**
 * Who counts towards the minimum group (Tim, 29 Nov): every booking that
 * counts towards the group, except test bookings (a test payment, made by a
 * test account). A test booking never confirms an event, and it is not in the
 * "N of M in" or "N more needed" numbers shown to the public.
 */
export function countsTowardsMinimum(booking: CountedBooking): boolean {
  return countsTowardsGroup(booking) && !booking.testPayment;
}

export type JoinedBooking = CountedBooking & {
  userId?: string | null;
  ticketQuantity?: number | string | null;
};

/**
 * "N joined" and the faces next to it, from one rule (Tim, 2 Dec: an event
 * showed "1/5 joined" beside two avatars).
 *
 * The number was the tickets of bookings that count towards the minimum, but
 * the avatars came from three other queries that each picked bookings their
 * own way: cancelled bookings, test bookings and checkouts never paid could
 * all put a face up that the number did not count.
 *
 * The rule now: the bookings that count are those countsTowardsMinimum keeps
 * (not cancelled, paid or settling, not a test booking). `count` is their
 * tickets; `userIds` are the people who made them, once each, in booking
 * order. The organiser is in it only if they booked a place themselves.
 * Extra tickets on one booking are guests with no face of their own, so a
 * row of avatars shows `userIds` and a "+N" for the rest of `count`.
 */
export function summariseJoined(bookings: JoinedBooking[]): { count: number; userIds: string[] } {
  const counted = (Array.isArray(bookings) ? bookings : []).filter(countsTowardsMinimum);
  const userIds: string[] = [];
  for (const booking of counted) {
    const userId = booking.userId ? String(booking.userId) : "";
    if (userId && !userIds.includes(userId)) userIds.push(userId);
  }
  return { count: sumBookingTicketQuantity(counted), userIds };
}

/**
 * How many faces to draw and the "+N" after them, so that the two always add
 * up to the joined count. Never more faces than people counted.
 */
export function avatarRowFor(joinedCount: number, facesAvailable: number, maxDisplay: number): { shown: number; extra: number } {
  const count = Math.max(0, Math.floor(Number(joinedCount) || 0));
  const shown = Math.max(0, Math.min(Math.floor(facesAvailable) || 0, Math.floor(maxDisplay) || 0, count));
  return { shown, extra: count - shown };
}

export function isPaidBooking(booking: CountedBooking): boolean {
  return !booking.cancelledAt && (PAID_BOOKING_STATUSES as readonly string[]).includes(String(booking.status));
}

/**
 * What a buyer is told about a minimum-group event, at checkout and in the
 * confirmation email. Tim's wording (Nov 2026), now that every ticket is
 * charged at checkout instead of held.
 */
export function groupPaymentPromise(mvgMin: number | null | undefined, deadline: Date | string | null | undefined): string {
  const people = Math.max(1, Number(mvgMin) || 1);
  const parsed = deadline ? new Date(deadline) : null;
  const by = parsed && !Number.isNaN(parsed.getTime())
    ? ` by ${formatInZone(parsed, DEFAULT_TIME_ZONE, { weekday: false })}`
    : "";
  return `You pay now. This event goes ahead once at least ${people} people have booked${by}. If it doesn't, you'll automatically get a full refund.`;
}

/**
 * The same promise after paying, said once (Tim, 8 Dec: the after-booking page
 * said it three times): "Paid. If fewer than 10 people join by 12 Dec 2026,
 * 09:30, you get a full refund." Tim's wording was "charged only if", but
 * checkout charges the card at once and refunds it when the group does not
 * form, so the line says what really happens.
 */
export function groupPaidLine(
  mvgMin: number | null | undefined,
  deadline: Date | string | null | undefined,
  paid: "Paid" | "Deposit paid" = "Paid",
): string {
  const people = Math.max(1, Number(mvgMin) || 1);
  const parsed = deadline ? new Date(deadline) : null;
  const by = parsed && !Number.isNaN(parsed.getTime())
    ? ` by ${formatInZone(parsed, DEFAULT_TIME_ZONE, { weekday: false })}`
    : "";
  return `${paid}. If fewer than ${people} ${people === 1 ? "person joins" : "people join"}${by}, you get a full refund.`;
}

/**
 * "@name" from whatever was typed as an Instagram: "@name", "name" or a link
 * like "instagram.com/name/". Null when there is no usable handle.
 */
export function instagramHandle(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let value = raw.trim();
  if (!value) return null;
  const fromLink = value.match(/instagram\.com\/([^/?#\s]+)/i);
  if (fromLink) value = fromLink[1];
  else if (/^https?:\/\//i.test(value) || value.includes("/")) return null;
  value = value.replace(/^@+/, "");
  return /^[A-Za-z0-9._]{1,30}$/.test(value) ? `@${value}` : null;
}

/** "Needs 10 people": the minimum in plain words, never "MVG" (Tim, 8 Dec). */
export function needsPeopleLabel(mvgMin: number | null | undefined): string {
  const people = Math.max(1, Number(mvgMin) || 1);
  return `Needs ${people} ${people === 1 ? "person" : "people"}`;
}

