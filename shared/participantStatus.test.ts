import { describe, expect, it } from "vitest";
import { TEST_BOOKING_SHORT, checkInWaitingLine, checkInWaitsForGroup, isUncountedTestBooking, participantStatus, testBookingNote } from "./participantStatus";
import { readableCode } from "./readableCode";

const NOW = new Date("2026-12-05T12:00:00Z");

describe("the check-in code waits for the group (Tim, 8 Dec)", () => {
  const forming = { requireMinimumParticipants: true, minimumParticipants: 10, currentParticipants: 3, mvgStatus: "pending" };

  it("waits while the minimum is not reached", () => {
    expect(checkInWaitsForGroup(forming)).toBe(10);
    expect(checkInWaitingLine(10)).toBe("Your check-in QR appears here once 10 people have joined.");
  });

  it("shows once the group is confirmed or the minimum is reached", () => {
    expect(checkInWaitsForGroup({ ...forming, mvgStatus: "met" })).toBeNull();
    expect(checkInWaitsForGroup({ ...forming, lifecycleStatus: "confirmed" })).toBeNull();
    expect(checkInWaitsForGroup({ ...forming, currentParticipants: 10 })).toBeNull();
  });

  it("never waits for events without a minimum", () => {
    expect(checkInWaitsForGroup({ requireMinimumParticipants: false, minimumParticipants: 10, currentParticipants: 0 })).toBeNull();
    expect(checkInWaitsForGroup(null)).toBeNull();
  });
});
const booked = { status: "confirmed", cancelledAt: null };

describe("one status per booking (Tim, 2 and 5 Dec)", () => {
  it("waits for the minimum, then confirms", () => {
    const event = { requireMinimumParticipants: true, minimumParticipants: 12, currentParticipants: 1, startDate: "2026-12-12" };
    expect(participantStatus(booked, event, NOW).label).toBe("Going, waiting for 11 people (1 of 12)");
    // Tim, 8 Dec: the people still needed, and "1 person" in the singular.
    expect(participantStatus(booked, { requireMinimumParticipants: true, minimumParticipants: 10, currentParticipants: 3, startDate: "2026-12-13" }, NOW).label)
      .toBe("Going, waiting for 7 people (3 of 10)");
    expect(participantStatus(booked, { ...event, currentParticipants: 11 }, NOW).label).toBe("Going, waiting for 1 person (11 of 12)");
    expect(participantStatus(booked, { ...event, currentParticipants: 12 }, NOW).label).toBe("Going, confirmed");
    expect(participantStatus(booked, { ...event, mvgStatus: "met" }, NOW).label).toBe("Going, confirmed");
    // The live count can reach the minimum before the server confirms it.
    expect(participantStatus(booked, { ...event, currentParticipants: 12, mvgStatus: "pending" }, NOW).label)
      .toBe("Going, minimum reached (12 of 12), confirming");
  });

  it("is just Going without a minimum, and never mentions the venue", () => {
    const status = participantStatus({ status: "pending" }, { startDate: "2026-12-06" }, NOW);
    expect(status.label).toBe("Going");
    expect(status.label).not.toMatch(/venue/i);
  });

  it("says cancelled, refunded or ended plainly", () => {
    expect(participantStatus({ status: "refunded" }, { startDate: "2026-12-06" }, NOW).label).toBe("Refunded");
    expect(participantStatus(booked, { status: "cancelled" }, NOW).label).toBe("Event cancelled");
    expect(participantStatus(booked, { startDate: "2026-11-01" }, NOW).label).toBe("You went");
    // Over from its end time, not a day later.
    expect(participantStatus(booked, { startDate: "2026-12-05", endTime: "10:00", city: "Barcelona" }, NOW).label).toBe("You went");
  });
});

describe("codes in plain words", () => {
  it("rewrites codes and keeps written text", () => {
    expect(readableCode("sound_system")).toBe("Sound system");
    expect(readableCode("air_conditioning")).toBe("Air conditioning");
    expect(readableCode("wifi")).toBe("Wi-Fi");
    expect(readableCode("free-parking")).toBe("Free parking");
    expect(readableCode("Sea view terrace")).toBe("Sea view terrace");
    expect(readableCode({ name: "full_kitchen" })).toBe("Full kitchen");
  });
});

describe("a test booking says why it is not counted (Tim, 18 Dec)", () => {
  const forming = { requireMinimumParticipants: true, minimumParticipants: 10, currentParticipants: 0, mvgStatus: "pending" };
  const testBooking = { status: "fully_paid", cancelledAt: null, testPayment: true };

  it("tells the person their own test booking is not in the 0 of 10", () => {
    expect(isUncountedTestBooking(testBooking)).toBe(true);
    expect(testBookingNote(testBooking, forming))
      .toBe("Test booking: your account is a test account, so this booking isn't counted in the 0 of 10.");
    // The status above it stays as it was.
    expect(participantStatus(testBooking, { ...forming, startDate: "2026-12-20" }, NOW).label)
      .toBe("Going, waiting for 10 people (0 of 10)");
  });

  it("names the joined count once the minimum is reached, or there is none", () => {
    expect(testBookingNote(testBooking, { ...forming, currentParticipants: 12, mvgStatus: "met" }))
      .toBe("Test booking: your account is a test account, so this booking isn't counted in the 12 joined.");
    expect(testBookingNote(testBooking, { requireMinimumParticipants: false, currentParticipants: 0 }))
      .toBe("Test booking: your account is a test account, so this booking isn't counted in the people who joined.");
  });

  it("says nothing for a normal, cancelled or refunded booking, or a cancelled event", () => {
    expect(testBookingNote({ status: "fully_paid", testPayment: false }, forming)).toBeNull();
    expect(testBookingNote({ status: "fully_paid" }, forming)).toBeNull();
    expect(testBookingNote({ ...testBooking, cancelledAt: "2026-12-17" }, forming)).toBeNull();
    expect(testBookingNote({ ...testBooking, status: "refunded" }, forming)).toBeNull();
    expect(testBookingNote(testBooking, { ...forming, status: "cancelled" })).toBeNull();
    expect(isUncountedTestBooking({ ...testBooking, cancelledAt: "2026-12-17" })).toBe(false);
  });

  it("has a short form for the cards", () => {
    expect(TEST_BOOKING_SHORT).toBe("You're in · test booking, not counted");
  });
});
