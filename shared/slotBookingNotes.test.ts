import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  bookingRefundPolicy,
  formatSlotWhen,
  formatSlotWhenShort,
  guestFullName,
  guestShortName,
  paidGuestStatus,
  slotAttendanceRefusal,
  slotAttendanceWindow,
  slotGuestCounts,
  slotGuestListPath,
  slotHouseRules,
  slotRefundPolicyLine,
  venueTimeZone,
} from "./slotBookingNotes";
import { slotCancellationTerms } from "./bookingCancellation";
import { slotPolicyText } from "./slotRefundPolicy";
import { slotRefundLine, slotTimeStartsAt } from "./slotCards";

describe("house rules of a slot booking (122.5)", () => {
  it("are the slot's own, else the venue's, else none", () => {
    expect(slotHouseRules("Arrive 10 minutes early.", "Venue rules")).toBe("Arrive 10 minutes early.");
    expect(slotHouseRules("   ", "No shoes on the mats.")).toBe("No shoes on the mats.");
    expect(slotHouseRules(null, "  ")).toBeNull();
  });
});

describe("the refund policy line (122.4)", () => {
  it("says non-refundable, and that a venue cancellation is refunded", () => {
    const line = slotRefundPolicyLine({ policy: "non_refundable", hours: 0, day: "2027-01-08", startTime: "18:00", city: "Barcelona" });
    expect(line).toMatch(/^Non-refundable: no refund if you cancel or don't show up\./);
    expect(line).toContain("If the venue cancels this date, you get a full refund automatically.");
  });

  it("gives the last moment of free cancellation in the venue's city", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-21T12:00:00Z"));
    onTestFinished(() => vi.useRealTimers());
    const line = slotRefundPolicyLine({ policy: "flexible", hours: 24, day: "2027-01-08", startTime: "18:00", city: "Barcelona" });
    expect(line).toBe(
      "Flexible: free cancellation until Thu 7 Jan, 18:00. After that, no refund, also if you don't show up."
      + " If the venue cancels this date, you get a full refund automatically.",
    );
    const amsterdam = slotRefundPolicyLine({ policy: "flexible", hours: 3, day: "2027-07-08", startTime: "09:30", city: "Amsterdam" });
    expect(amsterdam).toContain("Flexible: free cancellation until Thu 8 Jul, 06:30.");
  });

  it("uses the policy accepted at checkout over a later change of the slot", () => {
    expect(bookingRefundPolicy({ refundPolicy: "flexible", refundHours: 12 }, { refundPolicy: "non_refundable" })).toEqual({ policy: "flexible", hours: 12 });
    expect(bookingRefundPolicy(null, null)).toEqual({ policy: "non_refundable", hours: 0 });
  });

  it("reads a booking without a copy as non-refundable, as cancelling it does", () => {
    // Cancelling such a booking never refunds it (slotCancellationTerms), so
    // its emails must not promise free cancellation from the slot's policy.
    expect(bookingRefundPolicy({ refundPolicy: null }, { refundPolicy: "flexible", refundHours: 48 })).toEqual({ policy: "non_refundable", hours: 0 });
    const terms = slotCancellationTerms({ refundPolicy: null, refundHours: null }, { slug: "slot-2027-01-08-1800-abcd", startDate: "2027-01-08T12:00:00Z", startTime: "18:00", city: "Barcelona" } as any);
    expect(terms?.refundPolicy).toBe("non_refundable");
    // No booking at all (nothing was sold yet): the slot's policy.
    expect(bookingRefundPolicy(undefined, { refundPolicy: "flexible", refundHours: 48 })).toEqual({ policy: "flexible", hours: 48 });
  });
});

describe("one wording of the refund policy everywhere (122.4)", () => {
  it("is the same sentence on the slot detail, at checkout and in the emails", () => {
    for (const slot of [
      { refundPolicy: "non_refundable", refundHours: null },
      { refundPolicy: "flexible", refundHours: 24 },
      { refundPolicy: "flexible", refundHours: 3 },
    ] as const) {
      const start = slotTimeStartsAt({ venueCity: "Barcelona" }, "2027-01-08", "18:00");
      const checkout = slotPolicyText({ refundPolicy: slot.refundPolicy, refundHours: slot.refundHours }, start, "Europe/Madrid");
      const detail = slotRefundLine({ ...slot, venueCity: "Barcelona" }, start);
      const email = slotRefundPolicyLine({ policy: slot.refundPolicy, hours: slot.refundHours ?? 0, day: "2027-01-08", startTime: "18:00", city: "Barcelona" });
      expect(detail).toBe(checkout);
      expect(email.startsWith(`${checkout} `)).toBe(true);
    }
  });
});

describe("date and time of a slot", () => {
  it("is written in the venue's city", () => {
    expect(formatSlotWhen("2027-01-08", "18:00", "19:00", "Barcelona")).toBe("Fri 8 Jan 2027, 18:00 – 19:00");
    expect(formatSlotWhenShort("2027-01-08", "18:00", "Amsterdam")).toBe("Fri 8 Jan, 18:00");
    expect(venueTimeZone("Amsterdam")).toBe("Europe/Amsterdam");
    expect(venueTimeZone("Ubud")).toBe("Europe/Madrid");
  });
});

describe("guests as the venue sees them", () => {
  it("full name for the venue's list, first name and initial for the public calendar feed", () => {
    expect(guestFullName({ firstName: "Ana", lastName: "García", email: "ana@example.test" })).toBe("Ana García");
    expect(guestFullName({ email: "marc@example.test" })).toBe("marc");
    expect(guestShortName({ firstName: "Ana", lastName: "García" })).toBe("Ana G.");
    expect(guestShortName({})).toBe("Guest");
    expect(guestShortName({ firstName: "Tim", lastName: "(test)" })).toBe("Tim T.");
    expect(guestShortName({ firstName: "Ana", lastName: "álvarez" })).toBe("Ana Á.");
  });

  it("tells a cancellation without refund from a refunded one", () => {
    expect(paidGuestStatus({ status: "confirmed", amount: "20.00" })).toBe("booked");
    expect(paidGuestStatus({ status: "pending", amount: "20.00" })).toBe("booked");
    expect(paidGuestStatus({ status: "cancelled", cancelledAt: new Date(), keepPaymentOnCancel: true, amount: "20.00" })).toBe("cancelled_kept");
    expect(paidGuestStatus({ status: "refunded", cancelledAt: new Date(), amount: "20.00" })).toBe("cancelled_refunded");
    expect(paidGuestStatus({ status: "cancelled", cancelledAt: new Date(), amount: "20.00" })).toBe("cancelled_refunded");
    expect(paidGuestStatus({ status: "failed" })).toBeNull();
  });

  it("counts people booked, checked in and no-show over the bookings that hold a spot", () => {
    expect(slotGuestCounts([
      { status: "booked", people: 2, attendance: "attended" },
      { status: "booked", people: 1, attendance: "no_show" },
      { status: "booked", people: 1, attendance: "unknown" },
      { status: "cancelled_kept", people: 3, attendance: "unknown" },
    ])).toEqual({ booked: 4, checkedIn: 2, noShow: 1 });
  });

  it("links the guest list of a date inside Schedule", () => {
    expect(slotGuestListPath("slot-1", "2027-01-08", "18:00")).toBe("/venue-dashboard/slots/slot-1/guests?tab=schedule&day=2027-01-08&time=18%3A00");
  });
});

describe("when a slot guest can be checked in or marked no-show (122.7)", () => {
  // Wed 23 Dec 2026, 18:00 in Barcelona is 17:00 UTC.
  const window = slotAttendanceWindow("2026-12-23", "18:00", "Europe/Madrid");

  it("checks in from an hour before the start, and marks a no-show only once it has started", () => {
    expect(window).toEqual({ checkInFrom: new Date("2026-12-23T16:00:00Z"), noShowFrom: new Date("2026-12-23T17:00:00Z") });
    // Two days early, as the tester did.
    expect(slotAttendanceRefusal("no_show", window, new Date("2026-12-21T17:00:00Z"))).toBe("A no-show can be marked once the class has started.");
    expect(slotAttendanceRefusal("attended", window, new Date("2026-12-21T17:00:00Z"))).toBe("Check-in opens 1 hour before the start.");
    expect(slotAttendanceRefusal("attended", window, new Date("2026-12-23T16:00:00Z"))).toBeNull();
    expect(slotAttendanceRefusal("no_show", window, new Date("2026-12-23T16:59:00Z"))).not.toBeNull();
    expect(slotAttendanceRefusal("no_show", window, new Date("2026-12-23T17:00:00Z"))).toBeNull();
  });

  it("always lets a mark be undone", () => {
    expect(slotAttendanceRefusal("unknown", window, new Date("2026-12-01T10:00:00Z"))).toBeNull();
  });
});
