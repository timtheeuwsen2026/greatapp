import { describe, expect, it } from "vitest";
import { countedPlanDay, isShowableDate, planDayDate } from "./planDays";

describe("a plan day's date", () => {
  const start = new Date(2026, 11, 28, 0, 0, 0);

  it("keeps a day's own date", () => {
    expect(planDayDate("2026-12-30T12:00:00.000Z", start, 0)?.toISOString()).toBe("2026-12-30T12:00:00.000Z");
  });

  it("counts a day without a date from the start, as the venue form saves them", () => {
    expect(planDayDate(undefined, start, 0)?.getDate()).toBe(28);
    expect(planDayDate(undefined, start, 1)?.getDate()).toBe(29);
    expect(planDayDate("", start, 2)?.getDate()).toBe(30);
    expect(planDayDate("not a date", start, 0)?.getDate()).toBe(28);
  });

  it("is null without a valid start", () => {
    expect(planDayDate(undefined, null, 0)).toBeNull();
    expect(countedPlanDay(new Date(Number.NaN), 0)).toBeNull();
  });

  it("only shows valid dates", () => {
    expect(isShowableDate(new Date(Number.NaN))).toBe(false);
    expect(isShowableDate(undefined)).toBe(false);
    expect(isShowableDate(start)).toBe(true);
  });
});
