import { describe, it, expect } from "vitest";
import { attentionItems } from "./planAttention";

// Tim, 11 Dec (board PL1): "Needs your attention" moves to Plan, built from
// what the site already knows.

const now = new Date("2026-12-11T10:00:00Z").getTime();

const forming = {
  id: "b1",
  status: "confirmed",
  experience: {
    id: "e1",
    title: "Tapas night",
    startDate: "2026-12-20",
    requireMinimumParticipants: true,
    minimumParticipants: 6,
    currentParticipants: 4,
    mvgStatus: "pending",
  },
};

describe("Needs your attention", () => {
  it("is empty when nothing waits", () => {
    expect(attentionItems({ now })).toEqual([]);
    expect(attentionItems({ bookings: [], unreadMessages: 0, invitesToAnswer: 0, ideas: [], now })).toEqual([]);
  });

  it("lists, most urgent first: a balance to pay, invites, messages, groups forming, your ideas", () => {
    const items = attentionItems({
      now,
      bookings: [
        forming,
        {
          id: "b2",
          status: "deposit_paid",
          isDepositOnly: true,
          depositAmount: "100",
          balanceAmount: "250",
          balancePaid: false,
          balanceChargeStatus: "failed",
          balanceLinkToken: "tok",
          experience: { id: "t1", title: "Girona run retreat", startDate: "2027-02-01", currency: "EUR" },
        },
      ],
      invitesToAnswer: 2,
      unreadMessages: 3,
      ideas: [
        { id: "i1", title: "Cold plunge", mine: true, joinCount: 3, dateOptions: [{}, {}], chosenOptionId: null },
        { id: "i2", title: "Someone else's", mine: false, joinCount: 5 },
        { id: "i3", title: "Nobody yet", mine: true, joinCount: 0 },
      ],
    });
    expect(items.map((item) => item.key)).toEqual(["balance-b2", "invites", "messages", "group-b1", "idea-i1"]);
    expect(items[0]).toMatchObject({
      title: "Pay the rest for Girona run retreat",
      sub: "We couldn't charge your card · €250",
      href: "/api/trip-balance/pay/tok",
      external: true,
    });
    expect(items[1]).toMatchObject({ title: "2 invites to answer", action: "Reply", href: "/partner" });
    expect(items[2]).toMatchObject({ title: "3 unread messages", href: "/messages" });
    expect(items[3]).toMatchObject({ title: "Tapas night", sub: "Needs 2 more people · 4 of 6 in", action: "Invite", href: "/e/e1" });
    expect(items[4]).toMatchObject({ title: "Your idea · Cold plunge", sub: "3 people are in · pick a date", action: "Pick a date", href: "/ideas/i1" });
  });

  it("leaves out a balance the card will still pay, cancelled bookings, past events and formed groups", () => {
    const items = attentionItems({
      now,
      bookings: [
        { ...forming, id: "cancelled", status: "cancelled" },
        { ...forming, id: "past", experience: { ...forming.experience, startDate: "2026-11-01" } },
        { ...forming, id: "formed", experience: { ...forming.experience, mvgStatus: "met", currentParticipants: 6 } },
        {
          id: "auto",
          status: "deposit_paid",
          isDepositOnly: true,
          balanceAmount: "250",
          balancePaid: false,
          balanceChargeStatus: null,
          experience: { id: "t2", title: "Trip", startDate: "2027-02-01" },
        },
      ],
    });
    expect(items).toEqual([]);
  });
});
