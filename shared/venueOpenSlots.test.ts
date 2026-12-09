import { describe, expect, it } from "vitest";
import {
  collabLabels,
  formatSlotDay,
  formatSlotDays,
  formatSlotPrice,
  liveSlotOccurrences,
  nextOccurrences,
  openSlotInputSchema,
  slotIsCurrent,
  slotOccurrences,
  slotBookHref,
  slotOpenToCollab,
  slotRequestMessage,
  slotSummary,
  upcomingSlotDates,
  weekStrip,
  type OpenSlot,
} from "./venueOpenSlots";

const slot = (overrides: Partial<OpenSlot> = {}): OpenSlot => ({
  id: "s1",
  venueId: "v1",
  title: "Day pass",
  weekdays: ["tue", "thu"],
  startTime: "09:00",
  endTime: "18:00",
  spots: 4,
  pricePerPerson: 12,
  currency: "EUR",
  openTo: ["group"],
  startsOn: "2026-11-30", // a Monday
  repeatWeeks: 2,
  status: "published",
  ...overrides,
});

describe("open slot input", () => {
  const base = {
    venueId: "v1",
    title: "Day pass · coworking",
    weekdays: ["thu", "tue", "nope"],
    startTime: "09:00",
    endTime: "18:00",
    spots: "4",
    pricePerPerson: "12",
    openTo: ["group", "bogus"],
    startsOn: "2026-12-01",
    repeatWeeks: "8",
  };

  it("cleans days, numbers and open-to, and defaults to published in EUR", () => {
    const parsed = openSlotInputSchema.parse(base);
    expect(parsed.weekdays).toEqual(["tue", "thu"]);
    expect(parsed.spots).toBe(4);
    expect(parsed.pricePerPerson).toBe(12);
    expect(parsed.openTo).toEqual(["group"]);
    expect(parsed.repeatWeeks).toBe(8);
    expect(parsed.status).toBe("published");
    expect(parsed.currency).toBe("EUR");
  });

  it("falls back to Only bookings when nothing known is picked", () => {
    expect(openSlotInputSchema.parse({ ...base, openTo: [] }).openTo).toEqual(["bookings"]);
  });

  it("refuses no days, no spots and an end before the start", () => {
    expect(openSlotInputSchema.safeParse({ ...base, weekdays: [] }).success).toBe(false);
    expect(openSlotInputSchema.safeParse({ ...base, spots: 0 }).success).toBe(false);
    const backwards = openSlotInputSchema.safeParse({ ...base, startTime: "18:00", endTime: "09:00" });
    expect(backwards.success).toBe(false);
    if (!backwards.success) expect(backwards.error.issues[0].message).toMatch(/after the start/);
  });
});

describe("slot days", () => {
  it("lists the weekdays inside the weeks the slot runs", () => {
    expect(slotOccurrences(slot(), "2026-11-25", 30)).toEqual([
      "2026-12-01", "2026-12-03", "2026-12-08", "2026-12-10",
    ]);
  });

  it("gives the next days from today", () => {
    expect(nextOccurrences(slot(), "2026-12-02", 2)).toEqual(["2026-12-03", "2026-12-08"]);
  });

  it("knows when a slot is over", () => {
    expect(slotIsCurrent(slot(), "2026-12-13")).toBe(true);
    expect(slotIsCurrent(slot(), "2026-12-14")).toBe(false);
  });

  it("sorts the Book a spot rows across slots and skips drafts", () => {
    const rows = upcomingSlotDates(
      [slot(), slot({ id: "s2", title: "Meeting room", weekdays: ["wed"], startTime: "10:00", endTime: "12:00" }), slot({ id: "s3", status: "draft" })],
      "2026-12-01",
      3,
    );
    expect(rows.map((row) => `${row.slot.id}:${row.day}`)).toEqual(["s1:2026-12-01", "s2:2026-12-02", "s1:2026-12-03"]);
  });

  it("adds up the spots per day for the week strip", () => {
    const strip = weekStrip([slot(), slot({ id: "s2", weekdays: ["tue"], spots: 8 })], "2026-11-30");
    expect(strip.map((day) => `${day.label}${day.spots || ""}`)).toEqual(["Mon", "Tue12", "Wed", "Thu4", "Fri", "Sat", "Sun"]);
  });
});

describe("slot words", () => {
  it("writes days, prices and the card line as on the board", () => {
    expect(formatSlotDay("2026-12-01")).toBe("Tue 1 Dec");
    expect(formatSlotDays(["thu", "tue"])).toBe("Tue and Thu");
    expect(formatSlotDays(["mon", "tue", "wed", "thu", "fri"])).toBe("Mon to Fri");
    expect(formatSlotDays(["mon", "tue", "wed", "thu", "fri", "sat", "sun"])).toBe("Every day");
    expect(formatSlotPrice(0)).toBe("Free");
    expect(formatSlotPrice("12.50", "EUR")).toBe("€12.50");
    expect(slotSummary(slot())).toBe("Day pass · 09:00 to 18:00 · 4 spots · €12");
  });

  it("is open to collab only beyond bookings", () => {
    expect(slotOpenToCollab(slot({ openTo: ["bookings"] }))).toBe(false);
    expect(slotOpenToCollab(slot({ openTo: ["bookings", "exchange"] }))).toBe(true);
    expect(collabLabels([slot({ openTo: ["sponsor", "group"] }), slot({ openTo: ["exchange"], status: "draft" })]))
      .toEqual(["A group that brings people", "Sponsor"]);
  });

  it("writes the booking request the venue reads", () => {
    expect(slotRequestMessage(slot(), "2026-12-01", 2, " See you there ")).toBe(
      "Booking request: Day pass on Tue 1 Dec, 09:00 to 18:00.\n2 people · €12 per person.\nSee you there",
    );
  });
});

// Tim, 7 Dec: La Casa Coffee opened Monday 12:00 to 13:00, 4 spots, €10,
// every week for 4 weeks from 5 Dec. It was Live but showed only on the venue
// page; Events lists each of its coming days.
describe("live slot days for Events", () => {
  const laCasa = slot({
    id: "casa",
    venueId: "la-casa",
    title: "Lunch table",
    weekdays: ["mon"],
    startTime: "12:00",
    endTime: "13:00",
    spots: 4,
    pricePerPerson: 10,
    startsOn: "2026-12-05", // a Saturday
    repeatWeeks: 4,
  });
  const days = (list: Array<{ slot: OpenSlot; day: string }>) => list.map((entry) => `${entry.slot.id}:${entry.day}`);

  it("expands the weekly repeat into its dated days, and stops after the last week", () => {
    expect(days(liveSlotOccurrences([laCasa], "2026-12-07", { perSlot: 8 }))).toEqual([
      "casa:2026-12-07", "casa:2026-12-14", "casa:2026-12-21", "casa:2026-12-28",
    ]);
  });

  it("keeps at most perSlot days of each slot, 4 by default", () => {
    const long = { ...laCasa, repeatWeeks: 12 };
    expect(liveSlotOccurrences([long], "2026-12-07")).toHaveLength(4);
    expect(days(liveSlotOccurrences([long], "2026-12-07", { perSlot: 2 }))).toEqual(["casa:2026-12-07", "casa:2026-12-14"]);
  });

  it("leaves out today once the slot's time is over, and only then", () => {
    expect(days(liveSlotOccurrences([laCasa], "2026-12-07", { nowTime: "12:30" }))[0]).toBe("casa:2026-12-07");
    expect(days(liveSlotOccurrences([laCasa], "2026-12-07", { nowTime: "15:00" }))).toEqual([
      "casa:2026-12-14", "casa:2026-12-21", "casa:2026-12-28",
    ]);
  });

  it("starts at the slot's first day when that is still to come", () => {
    expect(days(liveSlotOccurrences([laCasa], "2026-12-01", { perSlot: 1 }))).toEqual(["casa:2026-12-07"]);
  });

  it("shows published slots only, never drafts or withdrawn ones, nor a slot that is over", () => {
    const shown = liveSlotOccurrences(
      [
        { ...laCasa, id: "draft", status: "draft" },
        { ...laCasa, id: "gone", status: "withdrawn" },
        { ...laCasa, id: "old", startsOn: "2026-10-05" },
        laCasa,
      ],
      "2026-12-07",
      { perSlot: 1 },
    );
    expect(days(shown)).toEqual(["casa:2026-12-07"]);
  });

  it("sorts across slots by day then time, keyed as the Book a spot sheet keys them", () => {
    const morning = slot({ id: "desk", weekdays: ["mon", "tue"], startTime: "09:00", endTime: "11:00", startsOn: "2026-12-01", repeatWeeks: 4 });
    const shown = liveSlotOccurrences([laCasa, morning], "2026-12-07", { perSlot: 2 });
    expect(days(shown)).toEqual(["desk:2026-12-07", "casa:2026-12-07", "desk:2026-12-08", "casa:2026-12-14"]);
    expect(shown[1].key).toBe("casa|2026-12-07");
  });

  it("links to the venue page with the slot and the day", () => {
    expect(slotBookHref("la-casa-coffee", "casa", "2026-12-14")).toBe("/v/la-casa-coffee?slot=casa&date=2026-12-14");
  });
});

// ── Schedule (board D7, point 78) ────────────────────────────────────────────

import {
  formatSlotPriceWithUnit,
  formatWeekRange,
  slotExpiresOn,
  slotIsExpired,
  slotIsSingleDate,
  slotsInWeek,
  weekStart,
  minutesClock,
  clockMinutes,
  openSlotInputSchema as d7Schema,
} from "./venueOpenSlots";

describe("the D7 week planner", () => {
  it("starts a week on Monday and names it like the board", () => {
    expect(weekStart("2026-12-09")).toBe("2026-12-07"); // a Wednesday
    expect(weekStart("2026-12-07")).toBe("2026-12-07");
    expect(weekStart("2026-12-13")).toBe("2026-12-07"); // Sunday
    expect(formatWeekRange("2026-12-07")).toBe("7 to 13 Dec");
    expect(formatWeekRange("2026-12-28")).toBe("28 Dec to 3 Jan");
  });

  it("puts each slot on the days of the week it happens", () => {
    const base = { id: "s", venueId: "v", title: "Run + sauna", startTime: "09:00", endTime: "10:00", spots: 6, pricePerPerson: 12, openTo: ["bookings"], status: "published" };
    const weekly = { ...base, weekdays: ["mon", "thu"], startsOn: "2026-12-01", repeatWeeks: 4 };
    const once = { ...base, id: "o", weekdays: ["sat"], startsOn: "2026-12-12", repeatWeeks: 1 };
    const gone = { ...base, id: "w", weekdays: ["tue"], startsOn: "2026-12-08", repeatWeeks: 1, status: "withdrawn" };
    const blocks = slotsInWeek([weekly, once, gone] as any, "2026-12-07");
    expect(blocks.map((block) => block.day)).toEqual(["2026-12-07", "2026-12-10", "2026-12-12"]);
    expect(slotIsSingleDate(once as any)).toBe(true);
    expect(slotIsSingleDate(weekly as any)).toBe(false);
  });

  it("reads and writes clock times", () => {
    expect(clockMinutes("17:30")).toBe(1050);
    expect(minutesClock(1050)).toBe("17:30");
    expect(minutesClock(-5)).toBe("00:00");
  });

  it("says the compensation per hour, person or slot, or in words", () => {
    expect(formatSlotPriceWithUnit({ pricePerPerson: 12, currency: "EUR", priceUnit: "person" })).toBe("€12 per person");
    expect(formatSlotPriceWithUnit({ pricePerPerson: "25", currency: "EUR", priceUnit: "hour" })).toBe("€25 per hour");
    expect(formatSlotPriceWithUnit({ pricePerPerson: 80, currency: "EUR", priceUnit: "slot" })).toBe("€80 per slot");
    expect(formatSlotPriceWithUnit({ pricePerPerson: null, currency: "EUR", priceUnit: "different", priceNote: "A free spot for each 7 people" })).toBe("A free spot for each 7 people");
    expect(formatSlotPriceWithUnit({ pricePerPerson: 0, currency: "EUR", priceUnit: "hour" })).toBe("Free");
  });

  it("asks for words when the compensation is different", () => {
    const input = { venueId: "v", title: "Open studio", weekdays: ["fri"], startTime: "17:00", endTime: "19:00", spots: 10, startsOn: "2026-12-11" };
    expect(d7Schema.safeParse({ ...input, priceUnit: "different" }).success).toBe(false);
    const ok = d7Schema.safeParse({ ...input, priceUnit: "different", priceNote: "Share of ticket sales", kind: "hours" });
    expect(ok.success && ok.data.kind).toBe("hours");
    const plain = d7Schema.safeParse(input);
    expect(plain.success && [plain.data.kind, plain.data.priceUnit]).toEqual(["slot", "person"]);
  });

  it("lets a slot expire 30 days after the venue last confirmed it", () => {
    const now = new Date("2026-12-09T12:00:00Z");
    expect(slotIsExpired({ confirmedAt: "2026-11-20T12:00:00Z" }, now)).toBe(false);
    expect(slotIsExpired({ confirmedAt: "2026-11-01T12:00:00Z" }, now)).toBe(true);
    expect(slotIsExpired({ confirmedAt: null, updatedAt: null }, now)).toBe(false);
    expect(slotExpiresOn({ confirmedAt: "2026-12-01T10:00:00Z" })).toBe("2026-12-31");
  });
});
