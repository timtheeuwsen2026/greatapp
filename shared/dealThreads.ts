/**
 * One Deals page for every role (Tim, point 91; boards B2B3 and D3).
 *
 * Deal rooms, offers and agreements are one list of threads. A thread is a
 * deal room; the offer a venue or an organiser sent lives inside it. The
 * status is the phase of the deal, not a tab:
 *
 *   negotiating  an offer came in or went out, or the two sides are talking
 *   agreed       an offer was accepted
 *   live         agreed, and the event is published and has not ended
 *   ended        declined, closed, cancelled, or the event is over
 *
 * The label on a thread says who has to move: "Awaiting venue" while the
 * other side has your offer, "Negotiating" otherwise. A new message or a
 * counter offer gives the thread a blue dot (unread).
 */

export type DealPhase = "negotiating" | "agreed" | "live" | "ended";
export const DEAL_PHASES: DealPhase[] = ["negotiating", "agreed", "live", "ended"];

/** The three steps of the bar in the status card. Ended is behind its own link. */
export const DEAL_STEPS = ["Negotiating", "Agreed", "Live"] as const;

/** Event statuses where the event is on the site and can be booked. */
const LIVE_EVENT_STATUSES = new Set(["approved", "published"]);

export type DealThread = {
  /** The deal room id, or "invite:<id>" for an email invite to a venue not on Great. */
  id: string;
  href: string;
  kind: "room" | "invite";
  title: string;
  counterpartName: string;
  counterpartRole: string | null;
  /** "Offer", "Collab idea", "Agreement"… shown after the other side's name. */
  subjectLabel: string;
  phase: DealPhase;
  /** On the thread: Negotiating, Awaiting venue, Agreed, Declined, Ended. */
  label: string;
  /** In the status card: the same, but Live once the event is on sale. */
  barLabel: string;
  waitingOn: "me" | "them" | null;
  hasUnread: boolean;
  /** Unread, or the next move is yours: the "Needs you today" group. */
  needsYou: boolean;
  preview: string | null;
  lastActivityAt: string | null;
  eventDate: string | null;
  experienceId: string | null;
};

export type DealsResponse = {
  threads: DealThread[];
  /** Threads that need you: the count next to Deals in the menus. */
  needsYou: number;
};

/** The other side in one word, for "Awaiting venue". */
export function roleWord(role: string | null | undefined): string | null {
  switch (String(role ?? "")) {
    case "venue_provider":
    case "venue":
      return "venue";
    case "creator":
    case "organiser":
    case "organizer":
      return "organiser";
    case "promoter":
      return "promoter";
    case "sponsor":
    case "brand":
      return "brand";
    case "service_provider":
      return "provider";
    default:
      return null;
  }
}

export type VenueDealStage = "negotiating" | "agreed" | "declined";

/**
 * Where a venue deal stands, read from the records that already hold it: the
 * organiser's offer (venue_contracts: pending, countered, accepted, declined)
 * and the venue's bids and counter offers (venue_offers: pending, accepted,
 * declined). Returns null when neither exists, so the room decides.
 */
export function venueDealStage(input: {
  contractStatus?: string | null;
  offerStatuses?: Array<string | null | undefined>;
}): { stage: VenueDealStage; waitingOn: "venue" | "organiser" | null } | null {
  const contract = input.contractStatus ? String(input.contractStatus) : null;
  const offers = (input.offerStatuses ?? []).map((status) => String(status ?? "pending"));
  if (contract === "accepted" || offers.includes("accepted")) return { stage: "agreed", waitingOn: null };
  if (contract === "pending") return { stage: "negotiating", waitingOn: "venue" };
  if (contract === "countered") return { stage: "negotiating", waitingOn: "organiser" };
  if (offers.some((status) => status === "pending" || status === "admin_review")) {
    return { stage: "negotiating", waitingOn: "organiser" };
  }
  if (contract === "declined" || contract === "cancelled") return { stage: "declined", waitingOn: null };
  if (!contract && offers.length > 0) return { stage: "declined", waitingOn: null };
  return null;
}

/** True once the event is over: its end, or a day after its start when it has no end. */
export function eventIsOver(
  start: string | Date | null | undefined,
  end: string | Date | null | undefined,
  now: Date = new Date(),
): boolean {
  const endTime = end ? new Date(end).getTime() : NaN;
  if (Number.isFinite(endTime)) return endTime < now.getTime();
  const startTime = start ? new Date(start).getTime() : NaN;
  if (Number.isFinite(startTime)) return startTime + 24 * 3600 * 1000 < now.getTime();
  return false;
}

export function dealPhase(input: {
  stage?: VenueDealStage | null;
  roomStatus?: string | null;
  eventStatus?: string | null;
  eventStart?: string | Date | null;
  eventEnd?: string | Date | null;
  now?: Date;
}): DealPhase {
  if (input.stage === "declined") return "ended";
  if (input.roomStatus === "closed") return "ended";
  if (input.eventStatus === "cancelled") return "ended";
  if (eventIsOver(input.eventStart, input.eventEnd, input.now)) return "ended";
  const agreed = input.stage === "agreed" || (!input.stage && input.roomStatus === "agreed");
  if (!agreed) return "negotiating";
  return LIVE_EVENT_STATUSES.has(String(input.eventStatus ?? "")) ? "live" : "agreed";
}

/**
 * The words on a thread and on its bar. An offer you sent reads "Awaiting
 * venue" (or organiser, promoter, brand) until the other side answers.
 */
export function dealLabels(input: {
  phase: DealPhase;
  waitingOn: "me" | "them" | null;
  otherRole?: string | null;
  declined?: boolean;
}): { label: string; barLabel: string } {
  switch (input.phase) {
    case "live":
      return { label: "Agreed", barLabel: "Live" };
    case "agreed":
      return { label: "Agreed", barLabel: "Agreed" };
    case "ended":
      return input.declined ? { label: "Declined", barLabel: "Declined" } : { label: "Ended", barLabel: "Ended" };
    default: {
      if (input.waitingOn === "them") {
        const who = roleWord(input.otherRole);
        const label = who ? `Awaiting ${who}` : "Awaiting reply";
        return { label, barLabel: label };
      }
      return { label: "Negotiating", barLabel: "Negotiating" };
    }
  }
}

/** How many of the three bar segments are filled: Negotiating 1, Agreed 2, Live 3. */
export function dealSteps(phase: DealPhase): number {
  if (phase === "live") return 3;
  if (phase === "agreed") return 2;
  if (phase === "negotiating") return 1;
  return 3;
}

/** "Needs you today" first, then the rest, newest activity first. */
export function sortDealThreads(threads: DealThread[]): DealThread[] {
  const time = (thread: DealThread) => (thread.lastActivityAt ? new Date(thread.lastActivityAt).getTime() : 0);
  return [...threads].sort((a, b) => {
    if (a.needsYou !== b.needsYou) return a.needsYou ? -1 : 1;
    return time(b) - time(a);
  });
}

/** The three groups of the page: needs you, open deals, and ended (behind a link). */
export function groupDealThreads(threads: DealThread[]): {
  needsYou: DealThread[];
  open: DealThread[];
  ended: DealThread[];
} {
  const sorted = sortDealThreads(threads);
  return {
    needsYou: sorted.filter((thread) => thread.phase !== "ended" && thread.needsYou),
    open: sorted.filter((thread) => thread.phase !== "ended" && !thread.needsYou),
    ended: sorted.filter((thread) => thread.phase === "ended"),
  };
}

/**
 * A line the deal room writes when an offer moves ("sent an offer: …"). It is
 * stored with the person who did it, starting with a small letter, and shown
 * as "You sent an offer: …" or "La Huella sent an offer: …".
 */
export function isActionLine(body: string | null | undefined): boolean {
  return !!body && /^[a-z]/.test(body);
}

export function actionLineText(body: string, actor: string): string {
  return `${actor} ${body}`;
}

/** Where a role's own deals page is: one route for every role. */
export const DEALS_PATH = "/deals";
export function dealRoomHref(roomId: string): string {
  return `${DEALS_PATH}/${roomId}`;
}
