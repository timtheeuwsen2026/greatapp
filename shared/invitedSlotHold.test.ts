import { describe, expect, it } from "vitest";
import {
  describeInviteHold,
  inviteHoldEndsAt,
  invitedSlotHold,
  openPartnerTypes,
} from "./invitedSlotHold";

const DAY = 24 * 60 * 60 * 1000;
const now = new Date("2026-11-29T12:00:00Z");
const daysAgo = (days: number) => new Date(now.getTime() - days * DAY);
const inDays = (days: number) => new Date(now.getTime() + days * DAY);

describe("a slot held for a directly invited partner (Tim, 29 Nov)", () => {
  it("opens as soon as the invited party declines", () => {
    const hold = invitedSlotHold({ status: "declined", invitedAt: daysAgo(1), eventStart: inDays(30), now });
    expect(hold.state).toBe("open");
    expect(hold.reason).toBe("declined");
  });

  it("stays closed after 6 days without an answer when the event is 30 days away", () => {
    const hold = invitedSlotHold({ status: "email_sent", invitedAt: daysAgo(6), eventStart: inDays(30), now });
    expect(hold.state).toBe("held");
    expect(hold.opensAt?.toISOString()).toBe(inDays(1).toISOString());
  });

  it("opens after 7 days without an answer", () => {
    expect(invitedSlotHold({ status: "opened", invitedAt: daysAgo(7), eventStart: inDays(30), now }).state).toBe("open");
    expect(invitedSlotHold({ status: "opened", invitedAt: daysAgo(7), now }).state).toBe("open");
  });

  it("opens after 3 days when the event is less than 10 days away", () => {
    expect(invitedSlotHold({ status: "email_sent", invitedAt: daysAgo(3), eventStart: inDays(8), now }).state).toBe("open");
    expect(invitedSlotHold({ status: "email_sent", invitedAt: daysAgo(2), eventStart: inDays(8), now }).state).toBe("held");
  });

  it("is filled, not open, once the invited party accepts", () => {
    const hold = invitedSlotHold({ status: "accepted", invitedAt: daysAgo(20), eventStart: inDays(30), now });
    expect(hold.state).toBe("filled");
  });

  it("opens 3 days in once the event comes within 10 days, not later", () => {
    // Invited with the event 12 days away: it comes within 10 days 2 days later,
    // and the 3-day minimum ends a day after that.
    const sent = daysAgo(0);
    expect(inviteHoldEndsAt(sent, inDays(12))?.toISOString()).toBe(inDays(3).toISOString());
    // Far away: the full 7 days.
    expect(inviteHoldEndsAt(sent, inDays(60))?.toISOString()).toBe(inDays(7).toISOString());
  });

  it("never holds a slot it cannot date", () => {
    expect(invitedSlotHold({ status: "email_sent", invitedAt: null, now }).state).toBe("open");
  });
});

describe("which partner types an idea still offers on the board", () => {
  const invite = (partnerType: string, status: string, days: number, who: Record<string, string> = { invitedUserId: "u1" }) => ({
    partnerType, status, createdAt: daysAgo(days), ...who,
  });

  it("keeps a held venue slot off the board and leaves the others", () => {
    expect(openPartnerTypes(["venue", "sponsor"], [invite("venue", "email_sent", 2)], inDays(30), now)).toEqual(["sponsor"]);
  });

  it("puts the venue slot back once the wait has run out or the venue declined", () => {
    expect(openPartnerTypes(["venue"], [invite("venue", "email_sent", 8)], inDays(30), now)).toEqual(["venue"]);
    expect(openPartnerTypes(["venue"], [invite("venue", "declined", 1)], inDays(30), now)).toEqual(["venue"]);
  });

  it("does not let a share link with nobody named hold a slot", () => {
    expect(openPartnerTypes(["community"], [invite("community", "link_generated", 1, {})], inDays(30), now)).toEqual(["community"]);
  });
});

describe("what the organiser is told", () => {
  it("names who they are waiting for and when the slot opens", () => {
    const hold = invitedSlotHold({ status: "email_sent", invitedAt: new Date("2026-11-26T10:00:00Z"), eventStart: "2027-02-01T10:00:00Z", now });
    expect(describeInviteHold(hold, "Raro Coffee")).toBe("Waiting for Raro Coffee, opens to others on 3 Dec");
  });
});
