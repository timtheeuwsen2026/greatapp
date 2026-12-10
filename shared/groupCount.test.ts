import { describe, expect, it } from "vitest";
import { countsTowardsGroup, countsTowardsMinimum, groupPaidLine, instagramHandle, isPaidBooking, needsPeopleLabel } from "./groupCount";

describe("the minimum in plain words (Tim, 8 Dec)", () => {
  it("says the payment promise once, with the number and the deadline", () => {
    expect(groupPaidLine(10, "2026-12-12T08:30:00Z")).toBe(
      "Paid. You are charged only if 10 people join by 12 Dec 2026, 09:30, otherwise a full refund.",
    );
    expect(groupPaidLine(10, null, "Deposit paid")).toBe(
      "Deposit paid. You are charged only if 10 people join, otherwise a full refund.",
    );
  });

  it("reads an Instagram handle from a name or a link", () => {
    expect(instagramHandle("@good.soles")).toBe("@good.soles");
    expect(instagramHandle("good_soles")).toBe("@good_soles");
    expect(instagramHandle("https://www.instagram.com/good.soles/?hl=en")).toBe("@good.soles");
    expect(instagramHandle("www.example.com/me")).toBeNull();
    expect(instagramHandle("")).toBeNull();
    expect(instagramHandle(undefined)).toBeNull();
  });

  it("says Needs 10 people, not MVG Required", () => {
    expect(needsPeopleLabel(10)).toBe("Needs 10 people");
    expect(needsPeopleLabel(1)).toBe("Needs 1 person");
  });
});

describe("who counts towards a minimum group", () => {
  it("counts a ticket charged at checkout, not only held or confirmed ones", () => {
    expect(countsTowardsGroup({ status: "fully_paid" })).toBe(true);
    expect(countsTowardsGroup({ status: "deposit_paid" })).toBe(true);
    expect(countsTowardsGroup({ status: "pending" })).toBe(true);
  });

  it("leaves out cancelled, refunded and failed bookings", () => {
    expect(countsTowardsGroup({ status: "fully_paid", cancelledAt: "2026-11-01" })).toBe(false);
    expect(countsTowardsGroup({ status: "refunded" })).toBe(false);
    expect(countsTowardsGroup({ status: "failed" })).toBe(false);
  });

  it("calls a booking paid only once the money is in", () => {
    expect(isPaidBooking({ status: "confirmed" })).toBe(true);
    expect(isPaidBooking({ status: "pending" })).toBe(false);
  });
});

describe("who counts towards the minimum (Tim, 29 Nov: test bookings do not)", () => {
  it("leaves out a test booking, paid or settling", () => {
    expect(countsTowardsMinimum({ status: "fully_paid", testPayment: true })).toBe(false);
    expect(countsTowardsMinimum({ status: "deposit_paid", testPayment: true })).toBe(false);
    expect(countsTowardsMinimum({ status: "pending", testPayment: true })).toBe(false);
  });

  it("counts a real booking exactly as the group does", () => {
    expect(countsTowardsMinimum({ status: "fully_paid", testPayment: false })).toBe(true);
    expect(countsTowardsMinimum({ status: "confirmed" })).toBe(true);
    expect(countsTowardsMinimum({ status: "fully_paid", cancelledAt: "2026-11-01" })).toBe(false);
    expect(countsTowardsMinimum({ status: "refunded" })).toBe(false);
  });

  it("still keeps a test booking in the group, so a cancelled event refunds it", () => {
    expect(countsTowardsGroup({ status: "fully_paid", testPayment: true })).toBe(true);
  });

  it("does not reach a minimum of 3 with 2 real bookings and 1 test booking", () => {
    const bookings = [
      { status: "fully_paid" },
      { status: "fully_paid" },
      { status: "fully_paid", testPayment: true },
    ];
    expect(bookings.filter(countsTowardsMinimum).length).toBe(2);
  });
});

describe("what a buyer is told about a minimum group", () => {
  it("uses Tim's wording with the group size and deadline", async () => {
    const { groupPaymentPromise } = await import("./groupCount");
    expect(groupPaymentPromise(10, "2026-11-20T22:59:00Z")).toBe(
      "You pay now. This event goes ahead once at least 10 people have booked by 20 Nov 2026, 23:59. If it doesn't, you'll automatically get a full refund.",
    );
  });
});

// Tim, 2 Dec: "1/5 joined" beside two avatars. The faces and the number now
// come from one rule.
import { avatarRowFor, summariseJoined } from "./groupCount";

describe("summariseJoined: the number and the faces", () => {
  it("leaves out cancelled, test and failed bookings from both", () => {
    const summary = summariseJoined([
      { userId: "tim", status: "fully_paid" },
      { userId: "ghost", status: "fully_paid", cancelledAt: "2026-12-01" },
      { userId: "tester", status: "fully_paid", testPayment: true },
      { userId: "failed", status: "failed" },
    ]);
    expect(summary).toEqual({ count: 1, userIds: ["tim"] });
  });

  it("shows one face per person, however many bookings they made", () => {
    const summary = summariseJoined([
      { userId: "tim", status: "fully_paid" },
      { userId: "tim", status: "pending" },
      { userId: "ana", status: "confirmed" },
    ]);
    expect(summary.userIds).toEqual(["tim", "ana"]);
    expect(summary.count).toBe(3);
  });

  it("counts guests on one booking in the number, with no face of their own", () => {
    const summary = summariseJoined([{ userId: "tim", status: "fully_paid", ticketQuantity: 3 }]);
    expect(summary).toEqual({ count: 3, userIds: ["tim"] });
  });
});

describe("avatarRowFor: faces plus +N add up to the count", () => {
  it("never draws more faces than people joined", () => {
    expect(avatarRowFor(1, 2, 3)).toEqual({ shown: 1, extra: 0 });
    expect(avatarRowFor(0, 2, 3)).toEqual({ shown: 0, extra: 0 });
  });

  it("puts the rest of the count after the faces", () => {
    expect(avatarRowFor(3, 1, 3)).toEqual({ shown: 1, extra: 2 });
    expect(avatarRowFor(10, 6, 3)).toEqual({ shown: 3, extra: 7 });
  });
});
