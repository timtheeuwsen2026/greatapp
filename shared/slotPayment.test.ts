import { describe, expect, it } from "vitest";
import {
  SLOT_HOLD_DAYS,
  SLOT_MIN_DEADLINE_HOURS,
  isSlotEventSlug,
  openSlotInputSchema,
  slotBookingLine,
  slotBookingOpensAt,
  slotDaySummary,
  slotEventSlug,
  slotGroupKey,
  slotHoldLine,
  slotMinimumDeadline,
  slotPaysOnline,
  slotUnitPrice,
  type OpenSlot,
} from "./venueOpenSlots";

/** Paying for open slots online and their minimum group (Tim, 11 Dec; La Huella). */

const gym = {
  id: "s", venueId: "v", title: "Open gym", weekdays: ["mon"], startTime: "10:00", endTime: "14:00", spots: 10,
  pricePerPerson: 10, currency: "EUR", openTo: ["bookings"], startsOn: "2026-12-14", repeatWeeks: 4,
  status: "published", slotMinutes: 60, ticketType: "paid", priceUnit: "hour", minPeople: 4, minScope: "time",
} as OpenSlot;

const input = {
  venueId: "v", title: "Open gym", weekdays: ["mon"], startTime: "10:00", endTime: "14:00", spots: 10,
  pricePerPerson: 10, startsOn: "2026-12-14", ticketType: "paid", slotMinutes: 60,
};

describe("the minimum in the slot form", () => {
  it("keeps a minimum and how it counts", () => {
    const parsed = openSlotInputSchema.parse({ ...input, minPeople: "4", minScope: "day" });
    expect(parsed).toMatchObject({ minPeople: 4, minScope: "day" });
  });

  it("reads empty, 0 and 1 as no minimum, counted per time", () => {
    for (const minPeople of ["", 0, 1, null, undefined]) {
      expect(openSlotInputSchema.parse({ ...input, minPeople })).toMatchObject({ minPeople: null, minScope: "time" });
    }
  });

  it("refuses a minimum above the spots (per day: the spots of all the day's times)", () => {
    expect(openSlotInputSchema.safeParse({ ...input, minPeople: 11 }).success).toBe(false);
    // Four times of 10 spots: 40 across the day.
    expect(openSlotInputSchema.safeParse({ ...input, minPeople: 11, minScope: "day" }).success).toBe(true);
    expect(openSlotInputSchema.safeParse({ ...input, minPeople: 41, minScope: "day" }).success).toBe(false);
  });
});

describe("the deadline and when a paid time opens", () => {
  it("is three hours before the time, in Barcelona time", () => {
    expect(SLOT_MIN_DEADLINE_HOURS).toBe(3);
    // 12:00 in Barcelona on 14 Dec is 11:00 UTC; three hours before is 08:00 UTC.
    expect(slotMinimumDeadline(gym, "2026-12-14", "12:00")?.toISOString()).toBe("2026-12-14T08:00:00.000Z");
  });

  it("is before the day's first time when the minimum counts per day", () => {
    expect(slotMinimumDeadline({ ...gym, minScope: "day" }, "2026-12-14", "12:00")?.toISOString()).toBe("2026-12-14T06:00:00.000Z");
    expect(slotGroupKey({ minScope: "day" }, "2026-12-14", "12:00")).toBe("2026-12-14|day");
    expect(slotGroupKey({ minScope: "time" }, "2026-12-14", "12:00")).toBe("2026-12-14|12:00");
  });

  it("opens a paid time with a minimum six days before its deadline, as a card hold lasts about a week", () => {
    expect(SLOT_HOLD_DAYS).toBe(6);
    expect(slotBookingOpensAt(gym, "2026-12-14", "12:00")?.toISOString()).toBe("2026-12-08T08:00:00.000Z");
    expect(slotBookingOpensAt({ ...gym, minPeople: null }, "2026-12-14", "12:00")).toBeNull();
    expect(slotBookingOpensAt({ ...gym, ticketType: "free", pricePerPerson: null }, "2026-12-14", "12:00")).toBeNull();
  });

  it("has no deadline without a minimum", () => {
    expect(slotMinimumDeadline({ ...gym, minPeople: 1 }, "2026-12-14", "12:00")).toBeNull();
  });
});

describe("what is paid online", () => {
  it("pays per person and per hour online; per slot and a price in words stay in the chat", () => {
    expect(slotPaysOnline(gym)).toBe(true);
    expect(slotPaysOnline({ ...gym, priceUnit: "person" })).toBe(true);
    expect(slotPaysOnline({ ...gym, ticketType: "pwyw", pricePerPerson: null })).toBe(true);
    expect(slotPaysOnline({ ...gym, priceUnit: "slot" })).toBe(false);
    expect(slotPaysOnline({ ...gym, priceUnit: "different" })).toBe(false);
    expect(slotPaysOnline({ ...gym, ticketType: "free" })).toBe(false);
  });

  it("prices one person for one time: per hour over the length of the time", () => {
    expect(slotUnitPrice(gym)).toBe(10);
    expect(slotUnitPrice({ ...gym, slotMinutes: 30 })).toBe(5);
    expect(slotUnitPrice({ ...gym, priceUnit: "person", slotMinutes: 30 })).toBe(10);
    expect(slotUnitPrice({ ...gym, slotMinutes: null })).toBe(40);
  });

  it("says plainly what Book does", () => {
    expect(slotBookingLine(gym)).toBe("Pick your hour. Nothing is charged until the minimum is reached.");
    expect(slotBookingLine({ ...gym, minPeople: null })).toBe("Pick your hour and pay to book.");
    expect(slotBookingLine({ ...gym, priceUnit: "different" }, "La Huella")).toMatch(/^Send a request and La Huella/);
    expect(slotHoldLine(4, "2026-12-14T08:00:00Z")).toBe(
      "Your card is held, not charged. You pay once 4 people are in, by Mon 14 Dec, 09:00. If not, the hold is released and you pay nothing.",
    );
  });
});

describe("a slot row's day", () => {
  it("says the spots left and how many are in", () => {
    const booked = { "2026-12-14|10:00": 2, "2026-12-14|11:00": 10 };
    expect(slotDaySummary({ ...gym, booked } as any, "2026-12-14", "10:00")).toBe("8 left · 2 of 4 needed");
    expect(slotDaySummary({ ...gym, booked } as any, "2026-12-14", "11:00")).toBe("Sold out · Going ahead");
    expect(slotDaySummary({ ...gym, booked, minPeople: null } as any, "2026-12-14")).toBe("4 times · 28 spots left");
  });
});

describe("the hidden event's page name", () => {
  it("is recognised, so the venue's Schedule shows it as the slot", () => {
    const slug = slotEventSlug("2026-12-14", "13:00", "ab12cd34");
    expect(slug).toBe("slot-2026-12-14-1300-ab12cd34");
    expect(isSlotEventSlug(slug)).toBe(true);
    expect(isSlotEventSlug("slot-machine-night")).toBe(false);
    expect(isSlotEventSlug(null)).toBe(false);
  });
});
