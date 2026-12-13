import { describe, expect, it } from "vitest";
import {
  actionLineText,
  dealLabels,
  dealPhase,
  dealSteps,
  eventIsOver,
  groupDealThreads,
  isActionLine,
  roleWord,
  venueDealStage,
  type DealThread,
} from "./dealThreads";

const NOW = new Date("2026-12-11T12:00:00Z");
const NEXT_WEEK = "2026-12-18T18:00:00Z";
const LAST_WEEK = "2026-12-04T18:00:00Z";

describe("where a venue deal stands (point 91)", () => {
  it("reads the organiser's offer and the venue's answers", () => {
    expect(venueDealStage({ contractStatus: "pending" })).toEqual({ stage: "negotiating", waitingOn: "venue" });
    expect(venueDealStage({ contractStatus: "countered", offerStatuses: ["pending"] })).toEqual({ stage: "negotiating", waitingOn: "organiser" });
    expect(venueDealStage({ contractStatus: "accepted" })).toEqual({ stage: "agreed", waitingOn: null });
    expect(venueDealStage({ contractStatus: "declined" })).toEqual({ stage: "declined", waitingOn: null });
    // A venue's bid on an open event, no organiser offer.
    expect(venueDealStage({ offerStatuses: ["pending"] })).toEqual({ stage: "negotiating", waitingOn: "organiser" });
    expect(venueDealStage({ offerStatuses: ["accepted"] })).toEqual({ stage: "agreed", waitingOn: null });
    expect(venueDealStage({ offerStatuses: ["declined"] })).toEqual({ stage: "declined", waitingOn: null });
    // An organiser who accepted the venue's counter offer: the contract may still read countered.
    expect(venueDealStage({ contractStatus: "countered", offerStatuses: ["accepted"] })).toEqual({ stage: "agreed", waitingOn: null });
    expect(venueDealStage({})).toBeNull();
  });
});

describe("the phase of a deal", () => {
  it("is Negotiating until an offer is accepted, then Agreed, and Live once the event is on sale", () => {
    expect(dealPhase({ stage: "negotiating", eventStatus: "draft", eventStart: NEXT_WEEK, now: NOW })).toBe("negotiating");
    expect(dealPhase({ stage: "agreed", eventStatus: "draft", eventStart: NEXT_WEEK, now: NOW })).toBe("agreed");
    expect(dealPhase({ stage: "agreed", eventStatus: "approved", eventStart: NEXT_WEEK, now: NOW })).toBe("live");
    expect(dealPhase({ stage: "agreed", eventStatus: "published", eventStart: NEXT_WEEK, now: NOW })).toBe("live");
  });

  it("ends when declined, closed, cancelled or over", () => {
    expect(dealPhase({ stage: "declined", eventStart: NEXT_WEEK, now: NOW })).toBe("ended");
    expect(dealPhase({ roomStatus: "closed", now: NOW })).toBe("ended");
    expect(dealPhase({ stage: "agreed", eventStatus: "cancelled", eventStart: NEXT_WEEK, now: NOW })).toBe("ended");
    expect(dealPhase({ stage: "agreed", eventStatus: "approved", eventStart: LAST_WEEK, now: NOW })).toBe("ended");
  });

  it("follows the room when there is no venue deal (a collab idea)", () => {
    expect(dealPhase({ roomStatus: "open", now: NOW })).toBe("negotiating");
    expect(dealPhase({ roomStatus: "agreed", now: NOW })).toBe("agreed");
  });

  it("knows when an event is over", () => {
    expect(eventIsOver(LAST_WEEK, null, NOW)).toBe(true);
    expect(eventIsOver(NEXT_WEEK, null, NOW)).toBe(false);
    // Running today, no end date: not over yet.
    expect(eventIsOver("2026-12-11T09:00:00Z", null, NOW)).toBe(false);
    expect(eventIsOver("2026-12-01T09:00:00Z", "2026-12-20T09:00:00Z", NOW)).toBe(false);
    expect(eventIsOver(null, null, NOW)).toBe(false);
  });

  it("fills one, two or three parts of the bar", () => {
    expect(dealSteps("negotiating")).toBe(1);
    expect(dealSteps("agreed")).toBe(2);
    expect(dealSteps("live")).toBe(3);
  });
});

describe("the words on a thread", () => {
  it("says Awaiting venue (or the other side's role) while your offer waits", () => {
    expect(dealLabels({ phase: "negotiating", waitingOn: "them", otherRole: "venue_provider" }).label).toBe("Awaiting venue");
    expect(dealLabels({ phase: "negotiating", waitingOn: "them", otherRole: "creator" }).label).toBe("Awaiting organiser");
    expect(dealLabels({ phase: "negotiating", waitingOn: "them", otherRole: "promoter" }).label).toBe("Awaiting promoter");
    expect(dealLabels({ phase: "negotiating", waitingOn: "them", otherRole: null }).label).toBe("Awaiting reply");
    expect(dealLabels({ phase: "negotiating", waitingOn: "me", otherRole: "venue_provider" }).label).toBe("Negotiating");
    expect(dealLabels({ phase: "negotiating", waitingOn: null }).label).toBe("Negotiating");
  });

  it("says Agreed on the thread and Live on the bar once the event is on sale", () => {
    expect(dealLabels({ phase: "live", waitingOn: null })).toEqual({ label: "Agreed", barLabel: "Live" });
    expect(dealLabels({ phase: "agreed", waitingOn: null })).toEqual({ label: "Agreed", barLabel: "Agreed" });
    expect(dealLabels({ phase: "ended", waitingOn: null, declined: true }).label).toBe("Declined");
    expect(dealLabels({ phase: "ended", waitingOn: null }).label).toBe("Ended");
  });

  it("names roles in one plain word", () => {
    expect(roleWord("venue_provider")).toBe("venue");
    expect(roleWord("creator")).toBe("organiser");
    expect(roleWord("sponsor")).toBe("brand");
    expect(roleWord("participant")).toBeNull();
  });

  it("writes an offer line with the person who did it", () => {
    expect(isActionLine("sent a counter offer: 75% of ticket sales.")).toBe(true);
    expect(isActionLine("Terms accepted.")).toBe(false);
    expect(actionLineText("sent an offer: 80% of ticket sales.", "You")).toBe("You sent an offer: 80% of ticket sales.");
  });
});

function thread(id: string, extra: Partial<DealThread>): DealThread {
  return {
    id,
    href: `/deals/${id}`,
    kind: "room",
    title: id,
    counterpartName: "La Huella",
    counterpartRole: "venue_provider",
    subjectLabel: "Offer",
    phase: "negotiating",
    label: "Negotiating",
    barLabel: "Negotiating",
    waitingOn: null,
    hasUnread: false,
    needsYou: false,
    preview: null,
    lastActivityAt: "2026-12-10T10:00:00Z",
    eventDate: null,
    experienceId: null,
    ...extra,
  };
}

describe("the groups of the Deals page", () => {
  it("puts what needs you first, the rest under Open deals, and ended deals behind the link", () => {
    const groups = groupDealThreads([
      thread("sent", { waitingOn: "them", label: "Awaiting venue", lastActivityAt: "2026-12-11T09:00:00Z" }),
      thread("counter", { hasUnread: true, needsYou: true, lastActivityAt: "2026-12-10T09:00:00Z" }),
      thread("live", { phase: "live", label: "Agreed", barLabel: "Live" }),
      thread("old", { phase: "ended", label: "Declined" }),
    ]);
    expect(groups.needsYou.map((row) => row.id)).toEqual(["counter"]);
    expect(groups.open.map((row) => row.id)).toEqual(["sent", "live"]);
    expect(groups.ended.map((row) => row.id)).toEqual(["old"]);
  });
});
