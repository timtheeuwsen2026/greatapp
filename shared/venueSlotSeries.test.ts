import { describe, expect, it } from "vitest";
import {
  GREAT_ABOVE_WALK_IN,
  SLOT_SERIES_WINDOW_WEEKS,
  formatRepeat,
  formatSpotsLeft,
  liveSlotOccurrences,
  moveSlotTime,
  nextOccurrences,
  nextSlotDateFrom,
  openSlotInputSchema,
  overlappingSlots,
  slotCutoffLine,
  slotDateOverrides,
  slotDateTimes,
  slotDatesBetween,
  slotIsCurrent,
  slotIsExpired,
  slotIsSingleDate,
  slotOccurrences,
  slotOnDate,
  slotsInWeek,
  slotTimeOpenAt,
  upcomingSlotDates,
  weekStrip,
  withClosedDays,
  type OpenSlot,
} from "./venueOpenSlots";

// Point 122 (Reboot Bruc): a venue creates a slot once and sets it to repeat
// every week. Every future date appears by itself, and the venue can change
// or cancel one week without changing the rest.

const reboot = (overrides: Partial<OpenSlot> = {}): OpenSlot => ({
  id: "reboot",
  venueId: "v1",
  title: "Hyrox class",
  weekdays: ["tue"],
  startTime: "18:00",
  endTime: "19:00",
  spots: 9,
  pricePerPerson: 20,
  walkInPrice: 25,
  currency: "EUR",
  openTo: ["bookings"],
  startsOn: "2026-12-22", // a Tuesday
  repeatWeeks: 1,
  repeatForever: true,
  status: "published",
  ticketType: "paid",
  priceUnit: "person",
  refundPolicy: "non_refundable",
  houseRules: "Arrive 10 minutes early. Late arrivals cannot join the class.",
  bookingCutoffHours: 2,
  ...overrides,
});

const TODAY = "2026-12-21"; // a Monday

describe("a weekly series with no end date (122.2)", () => {
  it("lists every week on a rolling window of 12 weeks from today", () => {
    const dates = slotDatesBetween(reboot(), TODAY, "2027-12-31", { today: TODAY });
    expect(dates).toHaveLength(SLOT_SERIES_WINDOW_WEEKS);
    expect(dates[0].day).toBe("2026-12-22");
    expect(dates[11].day).toBe("2027-03-09");
    expect(dates.every((entry) => entry.status === "scheduled")).toBe(true);
  });

  it("brings the next week into view by itself as the days pass", () => {
    const later = "2027-01-05";
    const dates = slotDatesBetween(reboot(), later, "2027-12-31", { today: later });
    expect(dates).toHaveLength(12);
    expect(dates[11].day).toBe("2027-03-23");
    // Never past the window, whatever is asked for.
    expect(slotOccurrences(reboot(), TODAY, 400, TODAY)).toHaveLength(12);
    expect(nextOccurrences(reboot(), TODAY, 50)).toHaveLength(12);
  });

  it("is always current, and repeatWeeks is ignored", () => {
    expect(slotIsCurrent(reboot({ repeatWeeks: 1 }), "2028-06-01")).toBe(true);
    expect(slotIsSingleDate(reboot({ repeatWeeks: 1 }))).toBe(false);
    expect(formatRepeat(1, true)).toBe("Every week, no end date");
  });

  it("does not expire when the venue does not confirm it, nor does a weekly paid series", () => {
    const now = new Date("2027-03-01T12:00:00Z");
    const old = { confirmedAt: "2026-12-01T12:00:00Z" };
    expect(slotIsExpired({ ...reboot(), ...old }, now)).toBe(false);
    expect(slotIsExpired({ ...reboot({ repeatForever: false, repeatWeeks: 12 }), ...old }, now)).toBe(false);
    // A free series with an end still expires, as before (79a(13)).
    expect(slotIsExpired({ ...reboot({ repeatForever: false, repeatWeeks: 12, ticketType: "free", pricePerPerson: null }), ...old }, now)).toBe(true);
  });

  it("shows in Events up to the window only", () => {
    const shown = liveSlotOccurrences([reboot()], TODAY, { perSlot: 40 });
    expect(shown).toHaveLength(12);
    expect(shown[shown.length - 1].day).toBe("2027-03-09");
  });
});

describe("one date changed or cancelled (122.2)", () => {
  const changed = reboot({
    dateExceptions: [
      { day: "2026-12-29", status: "changed", startTime: "19:00", endTime: "20:00", spots: 6, pricePerPerson: 15 },
      { day: "2027-01-05", status: "cancelled" },
    ],
  });

  it("gives the changed date its own time, spots and price, and leaves the rest of the series", () => {
    const [first, second, third] = slotDatesBetween(changed, TODAY, "2027-01-12", { today: TODAY });
    expect(first.slot.startTime).toBe("18:00");
    expect(second).toMatchObject({ day: "2026-12-29", status: "changed" });
    expect(second.slot).toMatchObject({ startTime: "19:00", endTime: "20:00", spots: 6, pricePerPerson: 15 });
    expect(second.series.startTime).toBe("18:00");
    // The cancelled 5 Jan is left out; 12 Jan is back to the series.
    expect(third).toMatchObject({ day: "2027-01-12", status: "scheduled" });
    expect(third.slot.startTime).toBe("18:00");
  });

  it("applies the overrides in Events, the venue page rows and the week strip", () => {
    const live = liveSlotOccurrences([changed], TODAY, { perSlot: 3 });
    expect(live.map((entry) => entry.day)).toEqual(["2026-12-22", "2026-12-29", "2027-01-12"]);
    expect(live[1].slot.startTime).toBe("19:00");
    expect(live[1].key).toBe("reboot|2026-12-29");
    expect(upcomingSlotDates([changed], TODAY, 2)[1].slot.spots).toBe(6);
    expect(weekStrip([changed], "2026-12-28").find((day) => day.day === "2026-12-29")?.spots).toBe(6);
    expect(slotOnDate(changed, "2026-12-29", { today: TODAY })?.pricePerPerson).toBe(15);
  });

  it("never offers a cancelled date, but shows it to the venue as cancelled", () => {
    expect(slotOnDate(changed, "2027-01-05", { today: TODAY })).toBeNull();
    expect(slotOccurrences(changed, "2027-01-05", 1, TODAY)).toEqual([]);
    const week = slotsInWeek([changed], "2027-01-04", TODAY);
    expect(week).toHaveLength(1);
    expect(week[0]).toMatchObject({ day: "2027-01-05", status: "cancelled" });
  });

  it("reads exceptions passed in over the ones on the slot", () => {
    const dates = slotDatesBetween(reboot(), "2026-12-22", "2026-12-22", { today: TODAY, exceptions: [{ day: "2026-12-22", status: "cancelled" }] });
    expect(dates).toEqual([]);
  });

  it("checks overlaps with each date's own time", () => {
    const other = { venueId: "v1", weekdays: ["tue"], startsOn: "2026-12-29", repeatWeeks: 1, startTime: "18:00", endTime: "18:30" };
    // On 29 Dec the class moved to 19:00, so 18:00 is free that day.
    expect(overlappingSlots(other, [changed])).toEqual([]);
    expect(overlappingSlots({ ...other, startTime: "19:00", endTime: "19:30" }, [changed])[0]?.day).toBe("2026-12-29");
  });
});

describe("booking cut-off (122.3)", () => {
  it("says when bookings close", () => {
    expect(slotCutoffLine(reboot())).toBe("Bookings close 2 hours before the start");
    expect(slotCutoffLine(reboot({ bookingCutoffHours: 1 }))).toBe("Bookings close 1 hour before the start");
    expect(slotCutoffLine(reboot({ bookingCutoffHours: null }))).toBeNull();
  });

  it("closes a time inside the cut-off, also across midnight", () => {
    expect(slotTimeOpenAt(reboot(), "2026-12-22", "18:00", "2026-12-22", "15:59")).toBe(true);
    expect(slotTimeOpenAt(reboot(), "2026-12-22", "18:00", "2026-12-22", "16:00")).toBe(false);
    expect(slotTimeOpenAt(reboot({ bookingCutoffHours: 24 }), "2026-12-22", "18:00", "2026-12-21", "18:30")).toBe(false);
    expect(slotTimeOpenAt(reboot({ bookingCutoffHours: null }), "2026-12-22", "18:00", "2026-12-22", "17:59")).toBe(true);
  });

  it("leaves a date out of Events once every time is past the cut-off", () => {
    const days = (nowTime: string) => liveSlotOccurrences([reboot()], "2026-12-22", { perSlot: 2, nowTime }).map((entry) => entry.day);
    expect(days("15:30")).toEqual(["2026-12-22", "2026-12-29"]);
    expect(days("16:30")).toEqual(["2026-12-29", "2027-01-05"]);
  });

  it("leaves a time that has begun or is past the cut-off out of the Book a spot rows, as the booking refuses it", () => {
    const rows = (nowTime: string | null, slot = reboot()) =>
      upcomingSlotDates([slot], "2026-12-22", 2, nowTime).map((entry) => entry.day);
    // Without the clock: today stays, as before.
    expect(rows(null)).toEqual(["2026-12-22", "2026-12-29"]);
    expect(rows("15:59")).toEqual(["2026-12-22", "2026-12-29"]);
    // 2 hours before 18:00: bookings closed.
    expect(rows("16:00")).toEqual(["2026-12-29", "2027-01-05"]);
    // No cut-off: open until it begins, not until it ends.
    const noCutoff = reboot({ bookingCutoffHours: null });
    expect(rows("17:59", noCutoff)).toEqual(["2026-12-22", "2026-12-29"]);
    expect(rows("18:15", noCutoff)).toEqual(["2026-12-29", "2027-01-05"]);
    // Cut into hours: the day stays while a later hour can still be booked.
    const hours = reboot({ bookingCutoffHours: null, endTime: "20:00", slotMinutes: 60 });
    expect(rows("18:15", hours)).toEqual(["2026-12-22", "2026-12-29"]);
    expect(rows("19:00", hours)).toEqual(["2026-12-29", "2027-01-05"]);
  });

  it("says Sold out when a time is full", () => {
    expect(formatSpotsLeft(0)).toBe("Sold out");
    expect(formatSpotsLeft(2)).toBe("2 left");
  });
});

describe("the slot form (122.1 to 122.5)", () => {
  const input = {
    venueId: "v1",
    title: "Hyrox class",
    weekdays: ["tue"],
    startTime: "18:00",
    endTime: "19:00",
    spots: "9",
    pricePerPerson: "20",
    startsOn: "2026-12-22",
    ticketType: "paid",
  };

  it("keeps every new field empty by default", () => {
    const parsed = openSlotInputSchema.parse(input);
    expect(parsed).toMatchObject({
      walkInPrice: null,
      refundPolicy: "non_refundable",
      refundHours: null,
      houseRules: null,
      bookingCutoffHours: null,
      repeatForever: false,
    });
  });

  it("reads the Reboot Bruc slot", () => {
    const parsed = openSlotInputSchema.parse({
      ...input,
      walkInPrice: "25",
      houseRules: "  Arrive 10 minutes early.  ",
      bookingCutoffHours: "2",
      repeatForever: true,
    });
    expect(parsed).toMatchObject({ walkInPrice: 25, pricePerPerson: 20, houseRules: "Arrive 10 minutes early.", bookingCutoffHours: 2, repeatForever: true });
  });

  it("refuses a Great price above the walk-in price", () => {
    const result = openSlotInputSchema.safeParse({ ...input, walkInPrice: "18" });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues[0].message).toBe(GREAT_ABOVE_WALK_IN);
    expect(openSlotInputSchema.safeParse({ ...input, walkInPrice: "20" }).success).toBe(true);
  });

  it("asks for the hours when the policy is Flexible, 1 to 168", () => {
    const missing = openSlotInputSchema.safeParse({ ...input, refundPolicy: "flexible", refundHours: "" });
    expect(missing.success).toBe(false);
    if (!missing.success) expect(missing.error.issues[0].path).toEqual(["refundHours"]);
    expect(openSlotInputSchema.safeParse({ ...input, refundPolicy: "flexible", refundHours: "200" }).success).toBe(false);
    expect(openSlotInputSchema.parse({ ...input, refundPolicy: "flexible", refundHours: "24" }).refundHours).toBe(24);
    // Non-refundable keeps no hours.
    expect(openSlotInputSchema.parse({ ...input, refundPolicy: "non_refundable", refundHours: "24" }).refundHours).toBeNull();
  });

  it("keeps the cut-off between 0 and 168 hours", () => {
    expect(openSlotInputSchema.safeParse({ ...input, bookingCutoffHours: "169" }).success).toBe(false);
    expect(openSlotInputSchema.safeParse({ ...input, bookingCutoffHours: "-1" }).success).toBe(false);
    expect(openSlotInputSchema.parse({ ...input, bookingCutoffHours: "0" }).bookingCutoffHours).toBeNull();
  });

  it("drops the walk-in price and refund policy of a free slot", () => {
    const parsed = openSlotInputSchema.parse({ ...input, ticketType: "free", walkInPrice: "25", refundPolicy: "flexible", refundHours: "24" });
    expect(parsed).toMatchObject({ walkInPrice: null, refundPolicy: "non_refundable", refundHours: null });
  });
});

describe("Edit this date (122.2)", () => {
  const series = reboot({ minPeople: null });

  it("keeps only what differs from the series", () => {
    const result = slotDateOverrides(series, { startTime: "19:00", endTime: "20:00" });
    expect(result).toEqual({ ok: true, same: false, overrides: { startTime: "19:00", endTime: "20:00", spots: null, pricePerPerson: null } });
    expect(slotDateOverrides(series, { startTime: "18:00", endTime: "19:00", spots: 9, pricePerPerson: 20 })).toMatchObject({ ok: true, same: true });
  });

  it("refuses a date price above the walk-in price, a missing price and backwards times", () => {
    expect(slotDateOverrides(series, { pricePerPerson: 30 })).toEqual({ ok: false, message: GREAT_ABOVE_WALK_IN });
    expect(slotDateOverrides(series, { pricePerPerson: "" })).toMatchObject({ ok: false });
    expect(slotDateOverrides(series, { startTime: "19:00", endTime: "18:00" })).toMatchObject({ ok: false, message: "The end time has to be after the start time" });
  });

  it("moves booked times with the date", () => {
    // One booking for the whole block: it keeps its one time.
    expect(moveSlotTime(series, { ...series, startTime: "19:00", endTime: "20:30" }, "18:00")).toEqual({ start: "19:00", end: "20:30" });
    // Cut into hours: each time moves as far as the start.
    const hours = { startTime: "17:00", endTime: "20:00", slotMinutes: 60 };
    expect(moveSlotTime(hours, { ...hours, startTime: "18:00", endTime: "21:00" }, "19:00")).toEqual({ start: "20:00", end: "21:00" });
    expect(moveSlotTime(hours, { ...hours, endTime: "19:00" }, "19:00")).toBeNull();
  });
});

describe("the time of one date (122.2)", () => {
  it("is the date's own time when the venue changed it, also once the date is cancelled", () => {
    const series = { startTime: "18:00", endTime: "19:00" };
    expect(slotDateTimes(series, null)).toEqual({ startTime: "18:00", endTime: "19:00" });
    expect(slotDateTimes(series, { startTime: "19:00", endTime: "20:00" })).toEqual({ startTime: "19:00", endTime: "20:00" });
    // A cancelled date that was never changed has no times of its own.
    expect(slotDateTimes(series, { startTime: null, endTime: null })).toEqual({ startTime: "18:00", endTime: "19:00" });
  });
});

describe("a day the venue closed, in the public lists", () => {
  it("is left out of the dates a card or row names, like a cancelled date", () => {
    const slot = reboot({ dateExceptions: [{ day: "2027-01-05", status: "changed", startTime: "19:00", endTime: "20:00" }] });
    const listed = withClosedDays(slot, ["2026-12-29", "2027-01-05"]);
    const days = slotDatesBetween(listed, TODAY, "2027-01-12", { today: TODAY }).map((entry) => [entry.day, entry.slot.startTime]);
    // The 29th is closed; the 5th keeps its own change (its row is the venue's).
    expect(days).toEqual([["2026-12-22", "18:00"], ["2027-01-05", "19:00"], ["2027-01-12", "18:00"]]);
    // Nothing closed: the slot as it was.
    expect(withClosedDays(slot, [])).toBe(slot);
  });
});

describe("the next date of a slot in the venue's Schedule list", () => {
  it("is today only while today's class is still to come", () => {
    // A Monday 12:00 lunch, Mon 21 Dec 2026.
    const lunch = reboot({ weekdays: ["mon"], startTime: "12:00", endTime: "13:00", startsOn: "2026-12-07" });
    expect(nextSlotDateFrom(lunch, "2026-12-21", "11:59")?.day).toBe("2026-12-21");
    expect(nextSlotDateFrom(lunch, "2026-12-21", "12:00")?.day).toBe("2026-12-28");
    expect(nextSlotDateFrom(lunch, "2026-12-21", "13:30")?.day).toBe("2026-12-28");
  });

  it("keeps today while a later time of the day can still be booked", () => {
    const gym = reboot({ weekdays: ["mon"], startTime: "10:00", endTime: "17:00", slotMinutes: 60, startsOn: "2026-12-07" });
    expect(nextSlotDateFrom(gym, "2026-12-21", "15:30")?.day).toBe("2026-12-21");
    expect(nextSlotDateFrom(gym, "2026-12-21", "16:00")?.day).toBe("2026-12-28");
  });

  it("goes by a moved date's own time", () => {
    const moved = reboot({
      weekdays: ["mon"], startTime: "12:00", endTime: "13:00", startsOn: "2026-12-07",
      dateExceptions: [{ day: "2026-12-21", status: "changed", startTime: "18:00", endTime: "19:00" }],
    });
    const next = nextSlotDateFrom(moved, "2026-12-21", "13:00");
    expect(next?.day).toBe("2026-12-21");
    expect(next?.slot.startTime).toBe("18:00");
  });
});
