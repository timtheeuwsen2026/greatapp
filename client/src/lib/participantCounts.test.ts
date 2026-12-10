import { describe, expect, it } from "vitest";
import {
  calculateMvgPercentage,
  formatCapacityParticipantCount,
  formatGroupNumbers,
  formatMvgParticipantCount,
} from "./participantCounts";

describe("participant count displays", () => {
  it("uses the MVG as a target while an event is forming", () => {
    expect(formatMvgParticipantCount(1, 3, false)).toBe("1 of 3 joined");
  });

  it("separates the achieved MVG from the total attendee count", () => {
    expect(formatMvgParticipantCount(4, 1, true)).toBe(
      "Minimum of 1 reached; 4 total joined",
    );
  });

  it("shows actual attendance against capacity after confirmation", () => {
    expect(formatCapacityParticipantCount(4, 25)).toBe("4 / 25 participants");
  });

  it("caps MVG completion percentages at 100", () => {
    expect(calculateMvgPercentage(4, 1)).toBe(100);
  });
});

describe("formatGroupNumbers (Tim, 8 Dec)", () => {
  it("names the minimum and the capacity, each once", () => {
    expect(formatGroupNumbers({ requireMinimumParticipants: true, minimumParticipants: 10, currentParticipants: 2, maxParticipants: 80 }))
      .toBe("10 needed · 80 spots");
  });

  it("says how many joined when there is no minimum", () => {
    expect(formatGroupNumbers({ currentParticipants: 3, maxParticipants: 80 })).toBe("3 joined · 80 spots");
    expect(formatGroupNumbers({ currentParticipants: 3 })).toBe("3 joined");
  });
});
