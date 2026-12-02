import { describe, expect, it } from "vitest";
import { REPEAT_MAX_EVENTS, repeatDays } from "./eventRepeat";

describe("Repeat in the event builder (board BuildDate)", () => {
  it("makes one day per week until the last day, the first excluded", () => {
    expect(repeatDays("2026-12-02", "weekly", "2026-12-23")).toEqual(["2026-12-09", "2026-12-16", "2026-12-23"]);
  });
  it("every 2 weeks and monthly, with the 31st on a short month's last day", () => {
    expect(repeatDays("2026-12-02", "every_2_weeks", "2026-12-31")).toEqual(["2026-12-16", "2026-12-30"]);
    expect(repeatDays("2027-01-31", "monthly", "2027-04-30")).toEqual(["2027-02-28", "2027-03-31", "2027-04-30"]);
  });
  it("nothing for once, no end, or bad days, and never more than the cap", () => {
    expect(repeatDays("2026-12-02", "none", "2027-12-31")).toEqual([]);
    expect(repeatDays("2026-12-02", "weekly", null)).toEqual([]);
    expect(repeatDays("2026-12-02", "weekly", "2030-01-01")).toHaveLength(REPEAT_MAX_EVENTS - 1);
  });
});
