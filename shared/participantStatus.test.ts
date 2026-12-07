import { describe, expect, it } from "vitest";
import { participantStatus } from "./participantStatus";
import { readableCode } from "./readableCode";

const NOW = new Date("2026-12-05T12:00:00Z");
const booked = { status: "confirmed", cancelledAt: null };

describe("one status per booking (Tim, 2 and 5 Dec)", () => {
  it("waits for the minimum, then confirms", () => {
    const event = { requireMinimumParticipants: true, minimumParticipants: 12, currentParticipants: 1, startDate: "2026-12-12" };
    expect(participantStatus(booked, event, NOW).label).toBe("Going, waiting for 12 people (1 of 12)");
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
