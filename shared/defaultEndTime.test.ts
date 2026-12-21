import { describe, expect, it } from "vitest";
import { defaultEndTime, endTimeFor, isClockTime, oneDayEndFits } from "./defaultEndTime";

describe("defaultEndTime", () => {
  it("adds two hours", () => {
    expect(defaultEndTime("18:00")).toBe("20:00");
    expect(defaultEndTime("09:15")).toBe("11:15");
    expect(defaultEndTime("00:00")).toBe("02:00");
  });

  it("wraps past midnight", () => {
    expect(defaultEndTime("23:30")).toBe("01:30");
    expect(defaultEndTime("22:00")).toBe("00:00");
    expect(defaultEndTime("23:59")).toBe("01:59");
  });

  it("reads a time with seconds", () => {
    expect(defaultEndTime("18:30:00")).toBe("20:30");
  });

  it("makes nothing up when there is no start", () => {
    expect(defaultEndTime("")).toBe("");
    expect(defaultEndTime("24:00")).toBe("");
    expect(defaultEndTime("6pm")).toBe("");
    expect(defaultEndTime("12:61")).toBe("");
  });
});

describe("isClockTime", () => {
  it("accepts HH:MM only", () => {
    expect(isClockTime("07:05")).toBe(true);
    expect(isClockTime("7:05")).toBe(false);
    expect(isClockTime("")).toBe(false);
    expect(isClockTime(null)).toBe(false);
  });
});

describe("oneDayEndFits", () => {
  it("takes an end later the same day", () => {
    expect(oneDayEndFits("18:00", "21:30")).toBe(true);
    expect(oneDayEndFits("08:00", "23:00")).toBe(true);
  });

  it("reads an end at or before the start as the next day for a night of up to 12 hours", () => {
    expect(oneDayEndFits("22:00", "00:15")).toBe(true);
    expect(oneDayEndFits("23:30", "00:30")).toBe(true);
    expect(oneDayEndFits("23:30", "01:30")).toBe(true);
    expect(oneDayEndFits("20:00", "08:00")).toBe(true);
  });

  it("refuses an end that would make the event longer than 12 hours", () => {
    expect(oneDayEndFits("18:00", "17:00")).toBe(false);
    expect(oneDayEndFits("18:00", "18:00")).toBe(false);
    expect(oneDayEndFits("20:00", "08:01")).toBe(false);
  });

  it("is false without two clock times", () => {
    expect(oneDayEndFits("", "20:00")).toBe(false);
    expect(oneDayEndFits("18:00", "soon")).toBe(false);
  });
});

describe("endTimeFor", () => {
  it("fills the end when the start is first set", () => {
    expect(endTimeFor({ start: "18:00", end: "", previousStart: "", sameDay: true })).toBe("20:00");
  });

  it("moves the end with the start while nobody edited it", () => {
    expect(endTimeFor({ start: "19:00", end: "20:00", previousStart: "18:00", sameDay: true })).toBe("21:00");
  });

  it("keeps an end that was typed", () => {
    expect(endTimeFor({ start: "19:00", end: "22:30", previousStart: "18:00", sameDay: true })).toBe("22:30");
  });

  it("resets a typed end that is now before the start on a one-day event", () => {
    expect(endTimeFor({ start: "21:00", end: "20:30", previousStart: "18:00", sameDay: true })).toBe("23:00");
    expect(endTimeFor({ start: "20:30", end: "20:30", previousStart: "18:00", sameDay: true })).toBe("22:30");
  });

  it("keeps a typed end that is before the start on a trip, it ends on a later day", () => {
    expect(endTimeFor({ start: "21:00", end: "10:00", previousStart: "18:00", sameDay: false })).toBe("10:00");
  });

  it("lets the wrapped default stand for a late start", () => {
    expect(endTimeFor({ start: "23:30", end: "", previousStart: "", sameDay: true })).toBe("01:30");
    expect(endTimeFor({ start: "23:30", end: "01:30", sameDay: true })).toBe("01:30");
    expect(endTimeFor({ start: "23:45", end: "01:30", previousStart: "23:30", sameDay: true })).toBe("01:45");
  });

  it("keeps a loaded end past midnight, the event builder used to replace it with the default", () => {
    expect(endTimeFor({ start: "22:00", end: "00:15", sameDay: true })).toBe("00:15");
    expect(endTimeFor({ start: "23:30", end: "00:30", sameDay: true })).toBe("00:30");
    expect(endTimeFor({ start: "22:00:00", end: "00:15:00", sameDay: true })).toBe("00:15:00");
  });

  it("fills a loaded draft that has a start but no end", () => {
    expect(endTimeFor({ start: "18:00", end: null, sameDay: true })).toBe("20:00");
    expect(endTimeFor({ start: "18:00", end: undefined, sameDay: false })).toBe("20:00");
  });

  it("fills a loaded end that is clearly wrong", () => {
    expect(endTimeFor({ start: "18:00", end: "00:22:99", sameDay: true })).toBe("20:00");
    expect(endTimeFor({ start: "18:00", end: "soon", sameDay: true })).toBe("20:00");
    expect(endTimeFor({ start: "18:00", end: "17:00", sameDay: true })).toBe("20:00");
    expect(endTimeFor({ start: "18:00", end: "18:00", sameDay: true })).toBe("20:00");
  });

  it("keeps a loaded end that makes sense", () => {
    expect(endTimeFor({ start: "18:00", end: "21:30", sameDay: true })).toBe("21:30");
  });

  it("does not invent an end without a start", () => {
    expect(endTimeFor({ start: "", end: "", sameDay: true })).toBe("");
    expect(endTimeFor({ start: null, end: undefined, sameDay: true })).toBe("");
  });

  it("clears an end that was only derived when the start is cleared, keeps a typed one", () => {
    expect(endTimeFor({ start: "", end: "20:00", previousStart: "18:00", sameDay: true })).toBe("");
    expect(endTimeFor({ start: "", end: "22:30", previousStart: "18:00", sameDay: true })).toBe("22:30");
  });
});
