import { describe, expect, it } from "vitest";
import { slotMinimumProgress } from "./venueOpenSlots";

describe("a slot's minimum group (Tim, 11 Dec)", () => {
  const booked = { "2026-12-14|17:00": 2, "2026-12-14|18:00": 1, "2026-12-15|17:00": 4 };

  it("has nothing to say without a minimum", () => {
    expect(slotMinimumProgress({ minPeople: null }, booked, "2026-12-14", "17:00")).toBeNull();
    expect(slotMinimumProgress({ minPeople: 1 }, booked, "2026-12-14", "17:00")).toBeNull();
  });

  it("counts one time when the minimum is per time", () => {
    expect(slotMinimumProgress({ minPeople: 4, minScope: "time" }, booked, "2026-12-14", "18:00")?.label).toBe("1 of 4 needed");
    expect(slotMinimumProgress({ minPeople: 4 }, booked, "2026-12-14", "17:00")?.label).toBe("2 of 4 needed");
  });

  it("shows the fullest time of the day when no time is picked", () => {
    expect(slotMinimumProgress({ minPeople: 4, minScope: "time" }, booked, "2026-12-14")?.count).toBe(2);
    expect(slotMinimumProgress({ minPeople: 4, minScope: "time" }, {}, "2026-12-14")?.label).toBe("0 of 4 needed");
  });

  it("adds up the whole day when the minimum is per day", () => {
    expect(slotMinimumProgress({ minPeople: 4, minScope: "day" }, booked, "2026-12-14", "18:00")?.label).toBe("3 of 4 needed");
    expect(slotMinimumProgress({ minPeople: 4, minScope: "day" }, booked, "2026-12-15")).toEqual({ count: 4, minimum: 4, met: true, label: "Going ahead" });
  });
});
