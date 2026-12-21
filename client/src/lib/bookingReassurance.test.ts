import { describe, expect, it } from "vitest";
import { bookingReassurance } from "./bookingReassurance";

// The line under Book. A venue slot time's page (opened from a booking email's
// share link) said "free cancellation up to 24h before" for a non-refundable slot.

const now = new Date("2026-12-21T12:00:00Z").getTime();
const inAWeek = new Date("2026-12-28T17:00:00Z");

describe("the line under Book", () => {
  it("promises free cancellation for an event more than a day away", () => {
    expect(bookingReassurance({ paid: true, refundedIfNoGroup: false, startsAt: inAWeek, slot: false, now }))
      .toBe("Secure payment with Stripe · free cancellation up to 24h before");
    expect(bookingReassurance({ paid: true, refundedIfNoGroup: true, startsAt: new Date(now + 3600_000), slot: false, now }))
      .toBe("Secure payment with Stripe · refunded if the group doesn't form");
  });

  it("says a venue slot's own policy, never the general free cancellation", () => {
    expect(bookingReassurance({
      paid: true,
      refundedIfNoGroup: false,
      startsAt: inAWeek,
      slot: true,
      slotPolicy: "Non-refundable: no refund if you cancel or don't show up.",
      now,
    })).toBe("Secure payment with Stripe · Non-refundable: no refund if you cancel or don't show up.");
    // Its policy not loaded yet: nothing about cancelling.
    expect(bookingReassurance({ paid: true, refundedIfNoGroup: false, startsAt: inAWeek, slot: true, slotPolicy: null, now }))
      .toBe("Secure payment with Stripe");
  });
});
