/**
 * The Promote page (Tim, 14 Dec, design D6 "Promote: one page for everyone,
 * event cards first"): every live event, with what a person earns per booking
 * made through their own link.
 *
 * The link anyone gets from "Get my link" is the ordinary referral link
 * (`POST /api/me/ensure-referral-code`), which tracks as a participant
 * referral. What such a link earns is decided at booking time in
 * `POST /api/bookings`: when the event's participant referral deal is
 * "commission_per_ticket", the referrer gets that percentage of the ticket
 * price, per ticket. A "milestone_barter" deal gives the stated reward once
 * enough friends have booked. Anything else earns nothing. The card says
 * exactly that, so it never promises more than the booking will pay.
 *
 * A perk that someone else funds (the venue, or a partner's Barter Deal) is
 * only shown once they agreed to it, as on the event page (`canPromisePerk`).
 */
import { canPromisePerk, type PerkApprovalInput } from "./perkApproval";
import { bookingClosedMessage, type EventDatesLike, type GroupDeadlineLike } from "./eventLifecycle";
import { eventCapacity } from "./ticketAvailability";

export type PromoteReward =
  | {
      kind: "per_ticket";
      /** Percentage of each ticket's price. */
      pct: number;
      /** What one ticket earns at the cheapest paid price. */
      amountPerTicket: number;
      /** True when tickets have different prices, so the amount is "from". */
      varies: boolean;
      currency: string;
    }
  | { kind: "milestone"; friends: number; reward: string }
  | { kind: "none" };

export type PromoteEvent = {
  id: string;
  slug: string | null;
  title: string;
  coverImageUrl: string | null;
  startDate: string | null;
  startTime: string | null;
  location: string | null;
  city: string | null;
  venueName: string | null;
  currency: string;
  reward: PromoteReward;
};

type RewardInput = PerkApprovalInput & {
  ticketSkus?: unknown;
  price?: string | number | null;
  currency?: string | null;
  eventPartners?: unknown;
};

function toAmount(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = typeof value === "number" ? value : Number.parseFloat(String(value));
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

/** The paid ticket prices of an event, falling back to the old single price. */
function paidTicketPrices(event: RewardInput): number[] {
  const tickets = Array.isArray(event.ticketSkus) ? event.ticketSkus : [];
  const prices = tickets
    .map((ticket: any) => toAmount(ticket?.pricePerPerson))
    .filter((price): price is number => price !== null);
  const all = prices.length > 0 ? prices : [toAmount(event.price)].filter((p): p is number => p !== null);
  return all.filter((price) => price > 0);
}

function roundCents(value: number): number {
  return Math.round(value * 100) / 100;
}

/** What a booking through the person's own referral link earns on this event. */
export function promoteRewardFor(event: RewardInput): PromoteReward {
  const perkInput = {
    ...event,
    partners: Array.isArray(event.eventPartners) ? (event.eventPartners as any[]) : null,
  };
  if (!canPromisePerk(perkInput)) return { kind: "none" };

  if (event.participantReferralDealType === "commission_per_ticket") {
    const pct = Number(event.participantReferralCommissionPct || 0);
    const prices = paidTicketPrices(event);
    // A free event pays nothing, whatever the percentage says.
    if (!(pct > 0) || prices.length === 0) return { kind: "none" };
    const cheapest = Math.min(...prices);
    return {
      kind: "per_ticket",
      pct,
      // Same sum as commissionService: price per person times the percentage.
      amountPerTicket: roundCents(cheapest * (pct / 100)),
      varies: prices.some((price) => price !== cheapest),
      currency: String(event.currency || "EUR").toUpperCase(),
    };
  }

  if (event.participantReferralDealType === "milestone_barter") {
    const friends = Math.max(1, Math.round(Number(event.participantReferralMilestoneAttendeeTarget) || 1));
    const reward = String(event.participantReferralMilestoneRewardDescription || "").trim();
    if (!reward) return { kind: "none" };
    return { kind: "milestone", friends, reward };
  }

  return { kind: "none" };
}

export type LiveEventCandidate = EventDatesLike & GroupDeadlineLike & {
  status?: string | null;
  hiddenFromPublic?: boolean | null;
  archivedAt?: unknown;
  maxParticipants?: number | string | null;
  ticketSkus?: unknown;
};

/**
 * Can this event be promoted right now? Published, listed (a slot time's
 * hidden event and "Hide from public" tests are not), dated, not started,
 * still on sale and not full.
 */
export function isLivePromotableEvent(
  event: LiveEventCandidate,
  bookedPeople: number,
  now: Date = new Date(),
): boolean {
  if (event.status !== "approved" && event.status !== "published") return false;
  if (event.hiddenFromPublic === true) return false;
  if (event.archivedAt) return false;
  if (!event.startDate) return false;
  if (bookingClosedMessage(event, now)) return false;
  const capacity = eventCapacity(event);
  if (capacity !== null && capacity > 0 && bookedPeople >= capacity) return false;
  return true;
}
