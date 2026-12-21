import { describe, expect, it } from "vitest";
import {
  bookingRefundPolicy,
  formatSlotWhen,
  formatSlotWhenShort,
  guestFullName,
  guestShortName,
  paidGuestStatus,
  slotGuestCounts,
  slotGuestListPath,
  slotHouseRules,
  slotRefundPolicyLine,
  venueTimeZone,
} from "./slotBookingNotes";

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
    const line = slotRefundPolicyLine({ policy: "flexible", hours: 24, day: "2027-01-08", startTime: "18:00", city: "Barcelona" });
    expect(line).toContain("Free cancellation until Thu 7 Jan 2027, 18:00 (Barcelona time).");
    const amsterdam = slotRefundPolicyLine({ policy: "flexible", hours: 3, day: "2027-07-08", startTime: "09:30", city: "Amsterdam" });
    expect(amsterdam).toContain("Free cancellation until Thu 8 Jul 2027, 06:30 (Amsterdam time).");
  });

  it("uses the policy accepted at checkout over a later change of the slot", () => {
    expect(bookingRefundPolicy({ refundPolicy: "flexible", refundHours: 12 }, { refundPolicy: "non_refundable" })).toEqual({ policy: "flexible", hours: 12 });
    expect(bookingRefundPolicy({ refundPolicy: null }, { refundPolicy: "flexible", refundHours: 48 })).toEqual({ policy: "flexible", hours: 48 });
    expect(bookingRefundPolicy(null, null)).toEqual({ policy: "non_refundable", hours: 0 });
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
