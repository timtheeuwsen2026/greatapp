/**
 * One status per booking, the same on every screen (Tim, 2 and 5 Dec):
 * the event page, Plan, My bookings and the cards.
 *
 *   below the minimum   "Going, waiting for 11 people (1 of 12)"  (people still needed)
 *   minimum reached     "Going, confirmed"
 *   no minimum          "Going"
 *
 * Participants never see "Waiting for venue": that is the organiser's matter.
 */

import { eventEndsAt } from "./eventTime";

export type ParticipantStatusTone = "going" | "waiting" | "confirmed" | "ended" | "off";

export type ParticipantStatus = { label: string; short: string; tone: ParticipantStatusTone };

type BookingLike = { status?: string | null; cancelledAt?: string | Date | null } | null | undefined;

type EventLike = {
  status?: string | null;
  lifecycleStatus?: string | null;
  requireMinimumParticipants?: boolean | null;
  minimumParticipants?: number | null;
  mvgMin?: number | null;
  currentParticipants?: number | null;
  participantCount?: number | null;
  mvgStatus?: string | null;
  mvgMet?: boolean | null;
  startDate?: string | Date | null;
  endDate?: string | Date | null;
  startTime?: string | null;
  endTime?: string | null;
  city?: string | null;
  location?: string | null;
} | null | undefined;

const INACTIVE = new Set(["cancelled", "refunded", "failed", "disputed", "expired"]);

/** True while the booking still holds a place. */
export function isBookingStanding(booking: BookingLike): boolean {
  return !!booking && !booking.cancelledAt && !INACTIVE.has(String(booking.status ?? ""));
}

/** Over once its end time has passed, in the event's own city time. */
function hasEnded(event: EventLike, now: Date): boolean {
  const end = eventEndsAt(event as any);
  return !!end && end.getTime() < now.getTime();
}

export function participantStatus(booking: BookingLike, event: EventLike, now: Date = new Date()): ParticipantStatus {
  if (event?.status === "cancelled" || event?.lifecycleStatus === "cancelled") {
    return { label: "Event cancelled", short: "Cancelled", tone: "off" };
  }
  if (!isBookingStanding(booking)) {
    const refunded = booking?.status === "refunded";
    return { label: refunded ? "Refunded" : "Cancelled", short: refunded ? "Refunded" : "Cancelled", tone: "off" };
  }
  if (hasEnded(event, now)) return { label: "You went", short: "Ended", tone: "ended" };
  if (!event?.requireMinimumParticipants) return { label: "Going", short: "Going", tone: "going" };

  const minimum = Number(event.minimumParticipants ?? event.mvgMin ?? 0);
  const count = Number(event.currentParticipants ?? event.participantCount ?? 0);
  // Confirmed is what the server has decided (the stored group status), the
  // same rule the refund policy reads, so the label never runs ahead of it.
  const stored = typeof event.mvgStatus === "string" && event.mvgStatus ? event.mvgStatus : null;
  const met = stored ? stored === "met" : (event.mvgMet === true || event.lifecycleStatus === "confirmed" || (minimum > 0 && count >= minimum));
  if (met || minimum <= 0) return { label: "Going, confirmed", short: "Going", tone: "confirmed" };
  if (count >= minimum) {
    return { label: `Going, minimum reached (${count} of ${minimum}), confirming`, short: "Going", tone: "waiting" };
  }
  // Tim, 8 Dec: the number is the people still needed, not the minimum.
  const needed = minimum - count;
  return {
    label: `Going, waiting for ${needed} ${needed === 1 ? "person" : "people"} (${count} of ${minimum})`,
    short: "Going",
    tone: "waiting",
  };
}

/**
 * The check-in code waits for the group (Tim, 8 Dec): while an event with a
 * minimum is still forming, the ticket shows "Your check-in QR appears here
 * once 10 people have joined." instead of the code. Returns that minimum while
 * the code should wait, or null when it can show: no minimum, or the minimum
 * is reached. The door scanner is not affected.
 */
export function checkInWaitsForGroup(event: EventLike): number | null {
  if (!event?.requireMinimumParticipants) return null;
  if (event.status === "cancelled" || event.lifecycleStatus === "cancelled") return null;
  const minimum = Number(event.minimumParticipants ?? event.mvgMin ?? 0);
  if (!(minimum > 0)) return null;
  const count = Number(event.currentParticipants ?? event.participantCount ?? 0);
  const reached = event.mvgStatus === "met"
    || event.mvgMet === true
    || event.lifecycleStatus === "confirmed"
    || count >= minimum;
  return reached ? null : minimum;
}

/** The line shown in place of the check-in code while the group forms. */
export function checkInWaitingLine(minimum: number): string {
  return `Your check-in QR appears here once ${minimum} ${minimum === 1 ? "person has" : "people have"} joined.`;
}
