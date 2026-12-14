import { describe, expect, it } from "vitest";
import { isLivePromotableEvent, promoteRewardFor } from "./promoteEvents";

describe("promoteRewardFor", () => {
  it("is the participant cashback percentage of the cheapest paid ticket", () => {
    expect(promoteRewardFor({
      participantReferralDealType: "commission_per_ticket",
      participantReferralCommissionPct: "10.00",
      ticketSkus: [{ pricePerPerson: 30 }, { pricePerPerson: 45 }],
      currency: "eur",
    })).toEqual({ kind: "per_ticket", pct: 10, amountPerTicket: 3, varies: true, currency: "EUR" });
  });

  it("falls back to the old single price and says nothing for a free event", () => {
    expect(promoteRewardFor({
      participantReferralDealType: "commission_per_ticket",
      participantReferralCommissionPct: 5,
      price: "20",
    })).toMatchObject({ kind: "per_ticket", amountPerTicket: 1, varies: false });
    expect(promoteRewardFor({
      participantReferralDealType: "commission_per_ticket",
      participantReferralCommissionPct: 5,
      ticketSkus: [{ pricePerPerson: 0 }],
    })).toEqual({ kind: "none" });
  });

  it("gives the milestone reward", () => {
    expect(promoteRewardFor({
      participantReferralDealType: "milestone_barter",
      participantReferralMilestoneAttendeeTarget: 3,
      participantReferralMilestoneRewardDescription: "a free coffee",
    })).toEqual({ kind: "milestone", friends: 3, reward: "a free coffee" });
  });

  it("hides a venue-backed perk the venue has not agreed to, and no deal means none", () => {
    expect(promoteRewardFor({
      participantReferralDealType: "commission_per_ticket",
      participantReferralCommissionPct: 10,
      participantReferralVenueBacked: true,
      ticketSkus: [{ pricePerPerson: 30 }],
    })).toEqual({ kind: "none" });
    expect(promoteRewardFor({ ticketSkus: [{ pricePerPerson: 30 }] })).toEqual({ kind: "none" });
  });
});

describe("isLivePromotableEvent", () => {
  const now = new Date("2026-12-14T10:00:00Z");
  const base = {
    status: "approved",
    startDate: "2026-12-16T12:00:00Z",
    startTime: "18:30",
    city: "Barcelona",
    maxParticipants: 10,
  };

  it("keeps a published, upcoming event with room", () => {
    expect(isLivePromotableEvent(base, 3, now)).toBe(true);
    expect(isLivePromotableEvent({ ...base, status: "published" }, 0, now)).toBe(true);
  });

  it("drops hidden slot events, drafts, archived, undated, started and full events", () => {
    expect(isLivePromotableEvent({ ...base, hiddenFromPublic: true }, 0, now)).toBe(false);
    expect(isLivePromotableEvent({ ...base, status: "draft" }, 0, now)).toBe(false);
    expect(isLivePromotableEvent({ ...base, archivedAt: new Date() }, 0, now)).toBe(false);
    expect(isLivePromotableEvent({ ...base, startDate: null }, 0, now)).toBe(false);
    expect(isLivePromotableEvent({ ...base, startDate: "2026-12-13T12:00:00Z" }, 0, now)).toBe(false);
    expect(isLivePromotableEvent(base, 10, now)).toBe(false);
  });
});
