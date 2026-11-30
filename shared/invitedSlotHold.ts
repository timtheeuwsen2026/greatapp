/**
 * A slot held for a partner who was invited directly (Tim, 29 Nov):
 *
 *   "Open slot with no response: the slot stays closed until the venue
 *    declines, or after 7 days. If the event is less than 10 days away,
 *    after 3 days."
 *
 * One rule, used by the Collab board, its open count, the suggestions, the
 * venue "open events" feed and the organiser's own view, so they never
 * disagree about whether a slot can be offered to somebody else.
 *
 *  - accepted          -> filled: nobody else is offered it
 *  - declined          -> open
 *  - no answer         -> held for 7 days after the invite, then open
 *  - event < 10 days   -> held for 3 days only (counted from now, so a slot
 *    away                 opens sooner as the event comes closer)
 */

import { DEFAULT_TIME_ZONE } from "./eventTime";

export const INVITE_HOLD_DAYS = 7;
export const INVITE_HOLD_DAYS_SHORT_NOTICE = 3;
/** An event closer than this gets the short hold. */
export const INVITE_SHORT_NOTICE_DAYS = 10;

const DAY = 24 * 60 * 60 * 1000;

export type InvitedSlotState = "held" | "open" | "filled";

export type InvitedSlotHold = {
  state: InvitedSlotState;
  /** Why: the invited party's answer, or that the wait ran out. */
  reason: "accepted" | "in_talks" | "declined" | "waiting" | "no_answer";
  /** While held: the moment the slot opens to others. */
  opensAt: Date | null;
};

const ACCEPTED = new Set(["accepted", "active", "confirmed"]);
/** An answer that is not a no: a counter-offer keeps the two sides talking. */
const IN_TALKS = new Set(["countered"]);
const DECLINED = new Set(["declined", "rejected", "cancelled", "withdrawn", "expired", "superseded", "countered_rejected"]);

function toDate(value: Date | string | null | undefined): Date | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * When a slot held for an unanswered invite opens to others: 7 days after the
 * invite, or 3 days after it once the event is less than 10 days away,
 * whichever comes first.
 */
export function inviteHoldEndsAt(
  invitedAt: Date | string | null | undefined,
  eventStart?: Date | string | null,
): Date | null {
  const sent = toDate(invitedAt);
  if (!sent) return null;
  const full = sent.getTime() + INVITE_HOLD_DAYS * DAY;
  const start = toDate(eventStart);
  if (!start) return new Date(full);
  const short = Math.max(
    sent.getTime() + INVITE_HOLD_DAYS_SHORT_NOTICE * DAY,
    start.getTime() - INVITE_SHORT_NOTICE_DAYS * DAY,
  );
  return new Date(Math.min(full, short));
}

/** Whether a slot with a direct invite on it can be offered to anybody else. */
export function invitedSlotHold(input: {
  /** The invite's (or venue contract's) status. */
  status: string | null | undefined;
  /** When the invite was sent. */
  invitedAt: Date | string | null | undefined;
  /** The event's start, or the idea's estimated start. Optional. */
  eventStart?: Date | string | null;
  now?: Date;
}): InvitedSlotHold {
  const status = String(input.status ?? "").toLowerCase();
  if (ACCEPTED.has(status)) return { state: "filled", reason: "accepted", opensAt: null };
  if (IN_TALKS.has(status)) return { state: "filled", reason: "in_talks", opensAt: null };
  if (DECLINED.has(status)) return { state: "open", reason: "declined", opensAt: null };

  const opensAt = inviteHoldEndsAt(input.invitedAt, input.eventStart);
  // No date to count from: never hold a slot forever on a row we cannot time.
  if (!opensAt) return { state: "open", reason: "no_answer", opensAt: null };
  const now = input.now ?? new Date();
  if (now.getTime() >= opensAt.getTime()) return { state: "open", reason: "no_answer", opensAt: null };
  return { state: "held", reason: "waiting", opensAt };
}

export type CollabInviteLike = {
  partnerType: string;
  status?: string | null;
  createdAt?: Date | string | null;
  /** A link-only invite names nobody, so it holds nothing. */
  email?: string | null;
  invitedUserId?: string | null;
};

/** A direct invite to a named partner (an account or an address), not a share link. */
export function invitesSomeoneSpecific(invite: CollabInviteLike): boolean {
  return !!(invite.invitedUserId || invite.email);
}

/**
 * The partner types of an idea still open to the board: each type sought,
 * minus the ones an invite to a specific partner is holding or has filled.
 */
export function openPartnerTypes(
  seekingTypes: readonly string[],
  invites: readonly CollabInviteLike[],
  eventStart?: Date | string | null,
  now: Date = new Date(),
): string[] {
  const closed = new Set<string>();
  for (const invite of invites) {
    if (!invitesSomeoneSpecific(invite)) continue;
    const hold = invitedSlotHold({ status: invite.status, invitedAt: invite.createdAt, eventStart, now });
    if (hold.state !== "open") closed.add(invite.partnerType);
  }
  return seekingTypes.filter((type) => !closed.has(type));
}

function shortDay(date: Date): string {
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: DEFAULT_TIME_ZONE });
}

/** The line the organiser sees under a direct invite: "Waiting for Raro Coffee, opens to others on 3 Dec". */
export function describeInviteHold(hold: InvitedSlotHold, name: string | null | undefined): string {
  const who = String(name ?? "").trim() || "them";
  if (hold.reason === "in_talks") return `In talks with ${who}. The slot stays closed to others.`;
  if (hold.state === "filled") return `${who} accepted. This slot is filled.`;
  if (hold.reason === "declined") return `${who} declined. The slot is open to others.`;
  if (hold.state === "open") return `No answer from ${who}. The slot is open to others.`;
  return `Waiting for ${who}, opens to others on ${shortDay(hold.opensAt!)}`;
}
