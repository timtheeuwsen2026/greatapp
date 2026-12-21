import { describe, expect, it } from "vitest";
import {
  dayLanes,
  firstFreeStart,
  formatSlotLength,
  formatSlotPriceWithUnit,
  openSlotInputSchema,
  overlappingSlots,
  slotIsFree,
  slotRequestMessage,
  slotTicketType,
  slotTimes,
  slotTimesWithSpots,
  type OpenSlot,
} from "./venueOpenSlots";
import { payoutDelayWords, slotPayout } from "./slotPayout";

const slot = (overrides: Partial<OpenSlot> = {}): OpenSlot => ({
  id: "s1",
  venueId: "v1",
  title: "Open gym",
  weekdays: ["fri"],
  startTime: "17:00",
  endTime: "22:00",
  spots: 3,
  pricePerPerson: null,
  currency: "EUR",
  openTo: ["bookings"],
  startsOn: "2026-12-11", // a Friday
  repeatWeeks: 4,
  status: "published",
  ...overrides,
});

describe("bookable times (La Huella, 10 Dec)", () => {
  it("cuts a block into times of the slot length", () => {
    expect(slotTimes(slot({ slotMinutes: 60 })).map((time) => time.start)).toEqual(["17:00", "18:00", "19:00", "20:00", "21:00"]);
    expect(slotTimes(slot({ slotMinutes: 30 }))).toHaveLength(10);
    // A last piece shorter than the length is left out.
    expect(slotTimes(slot({ slotMinutes: 90 })).map((time) => `${time.start}-${time.end}`)).toEqual(["17:00-18:30", "18:30-20:00", "20:00-21:30"]);
  });

  it("keeps the whole block as one booking without a length", () => {
    expect(slotTimes(slot())).toEqual([{ start: "17:00", end: "22:00" }]);
    expect(slotTimes(slot({ slotMinutes: null }))).toHaveLength(1);
  });

  it("gives each time its own spots left", () => {
    const times = slotTimesWithSpots(slot({ slotMinutes: 60 }), "2026-12-11", {
      "2026-12-11|18:00": 3,
      "2026-12-11|19:00": 1,
      "2026-12-18|17:00": 3, // another day
    });
    expect(times.map((time) => [time.start, time.left, time.full])).toEqual([
      ["17:00", 3, false],
      ["18:00", 0, true],
      ["19:00", 2, false],
      ["20:00", 3, false],
      ["21:00", 3, false],
    ]);
  });

  it("says the length in words", () => {
    expect(formatSlotLength(null)).toBeNull();
    expect(formatSlotLength(30)).toBe("Every 30 min");
    expect(formatSlotLength(60)).toBe("Every hour");
    expect(formatSlotLength(90)).toBe("Every 1 h 30 min");
  });

  it("checks the length fits the block", () => {
    const base = { venueId: "v1", title: "Open gym", weekdays: ["fri"], startTime: "17:00", endTime: "18:00", spots: 3, startsOn: "2026-12-11", ticketType: "free" };
    expect(openSlotInputSchema.safeParse({ ...base, slotMinutes: 90 }).success).toBe(false);
    expect(openSlotInputSchema.safeParse({ ...base, slotMinutes: 5 }).success).toBe(false);
    const ok = openSlotInputSchema.safeParse({ ...base, slotMinutes: "30" });
    expect(ok.success && ok.data.slotMinutes).toBe(30);
  });
});

describe("ticket types (Tim, 10 Dec)", () => {
  const base = { venueId: "v1", title: "Meet and coffee", weekdays: ["fri"], startTime: "09:00", endTime: "10:00", spots: 8, startsOn: "2026-12-11" };

  it("reads old slots from their price", () => {
    expect(slotTicketType({ pricePerPerson: null })).toBe("free");
    expect(slotTicketType({ pricePerPerson: "0.00", ticketType: "paid" })).toBe("free");
    expect(slotTicketType({ pricePerPerson: "12.00", ticketType: "paid" })).toBe("paid");
    expect(slotTicketType({ pricePerPerson: null, priceUnit: "different" })).toBe("paid");
    expect(slotIsFree({ pricePerPerson: 12, ticketType: "free" })).toBe(true);
  });

  it("needs a price for Paid, and drops it for Free", () => {
    expect(openSlotInputSchema.safeParse({ ...base, ticketType: "paid" }).success).toBe(false);
    const free = openSlotInputSchema.safeParse({ ...base, ticketType: "free", pricePerPerson: 12 });
    expect(free.success && [free.data.ticketType, free.data.pricePerPerson]).toEqual(["free", null]);
    const pwyw = openSlotInputSchema.safeParse({ ...base, ticketType: "pwyw" });
    expect(pwyw.success && pwyw.data.ticketType).toBe("pwyw");
    // No ticket type sent (an older client): worked out from the price.
    const old = openSlotInputSchema.safeParse({ ...base, pricePerPerson: "12" });
    expect(old.success && old.data.ticketType).toBe("paid");
  });

  it("keeps the line, the photo and the add-on ids", () => {
    const parsed = openSlotInputSchema.safeParse({
      ...base,
      ticketType: "free",
      description: "  Coffee and a chat  ",
      photoUrl: "https://example.com/p.jpg",
      addonIds: ["coffee"],
    });
    expect(parsed.success && [parsed.data.description, parsed.data.photoUrl, parsed.data.addonIds]).toEqual([
      "Coffee and a chat",
      "https://example.com/p.jpg",
      ["coffee"],
    ]);
    expect(openSlotInputSchema.safeParse({ ...base, ticketType: "free", photoUrl: "javascript:alert(1)" }).success).toBe(false);
  });

  it("says the price as the card does", () => {
    expect(formatSlotPriceWithUnit({ pricePerPerson: 12, currency: "EUR", ticketType: "free" })).toBe("Free");
    expect(formatSlotPriceWithUnit({ pricePerPerson: 5, currency: "EUR", ticketType: "pwyw" })).toBe("Pay what you want");
    expect(formatSlotPriceWithUnit({ pricePerPerson: 12, currency: "EUR", ticketType: "paid", priceUnit: "person" })).toBe("€12 per person");
  });

  it("puts the chosen time in a booking request", () => {
    const message = slotRequestMessage(slot({ pricePerPerson: 10 }), "2026-12-11", 2, "", { start: "18:00", end: "19:00" });
    expect(message).toContain("Fri 11 Dec, 18:00 to 19:00.");
  });
});

// Tim, 9 Dec: a new slot at the same time as an old one was drawn exactly on
// top of it, so the old one looked replaced.
describe("overlapping slots", () => {
  const lunch = slot({ id: "lunch", title: "Lunch", weekdays: ["fri"], startTime: "12:00", endTime: "14:00", repeatWeeks: 1 });
  const weekly = slot({ id: "weekly", title: "Gym", weekdays: ["mon", "fri"], startTime: "17:00", endTime: "19:00", startsOn: "2026-12-07", repeatWeeks: 8 });
  const other = slot({ id: "other", venueId: "v2", startTime: "12:00", endTime: "14:00", repeatWeeks: 1 });
  const gone = slot({ id: "gone", status: "withdrawn", startTime: "12:00", endTime: "14:00", repeatWeeks: 1 });
  const all = [lunch, weekly, other, gone];

  it("finds a slot of the same venue at an overlapping time on the same day", () => {
    const found = overlappingSlots({ venueId: "v1", weekdays: ["fri"], startsOn: "2026-12-11", repeatWeeks: 1, startTime: "13:00", endTime: "15:00" }, all);
    expect(found.map((entry) => [entry.slot.id, entry.day])).toEqual([["lunch", "2026-12-11"]]);
  });

  it("finds a weekly slot on a later week", () => {
    const found = overlappingSlots({ venueId: "v1", weekdays: ["mon"], startsOn: "2026-12-21", repeatWeeks: 1, startTime: "18:00", endTime: "20:00" }, all);
    expect(found.map((entry) => [entry.slot.id, entry.day])).toEqual([["weekly", "2026-12-21"]]);
  });

  it("leaves different times, other days, other venues, withdrawn slots and the slot itself alone", () => {
    expect(overlappingSlots({ venueId: "v1", weekdays: ["fri"], startsOn: "2026-12-11", repeatWeeks: 1, startTime: "14:00", endTime: "15:00" }, all)).toEqual([]);
    expect(overlappingSlots({ venueId: "v1", weekdays: ["sat"], startsOn: "2026-12-12", repeatWeeks: 1, startTime: "12:00", endTime: "14:00" }, all)).toEqual([]);
    expect(overlappingSlots({ venueId: "v1", weekdays: ["fri"], startsOn: "2026-12-11", repeatWeeks: 1, startTime: "12:00", endTime: "14:00" }, all, "lunch")).toEqual([]);
  });

  it("puts overlapping blocks side by side in the planner", () => {
    const lanes = dayLanes([
      { key: "a", startTime: "17:00", endTime: "19:00" },
      { key: "b", startTime: "17:00", endTime: "19:00" },
      { key: "c", startTime: "18:00", endTime: "20:00" },
      { key: "d", startTime: "20:00", endTime: "21:00" },
    ]);
    expect(lanes.a.lanes).toBe(3);
    expect(new Set([lanes.a.lane, lanes.b.lane, lanes.c.lane]).size).toBe(3);
    expect(lanes.d).toEqual({ lane: 0, lanes: 1 });
  });

  it("starts a new slot at the first free time of the day", () => {
    expect(firstFreeStart([{ startTime: "17:00", endTime: "19:00" }], "17:00", 120)).toBe("19:00");
    expect(firstFreeStart([{ startTime: "09:00", endTime: "10:00" }], "17:00", 120)).toBe("17:00");
    expect(firstFreeStart([{ startTime: "17:00", endTime: "22:00" }], "17:00", 120)).toBeNull();
  });
});

describe("payout per booking (La Huella, 10 Dec; Great's slot fee since point 122)", () => {
  it("takes Great's slot fee from the great price and pays out a day after the session", () => {
    expect(payoutDelayWords()).toBe("1 day");
    // Platform default bands: up to €14.99 pays €2.
    const per = slotPayout(slot({ pricePerPerson: 10, ticketType: "paid", priceUnit: "person" }), { onlinePayment: true });
    expect(per).toMatchObject({ price: 10, fee: 2, perBooking: 8 });
    expect(per.line).toBe("Great price €10 · Great's fee €2 · You receive €8 per person · paid out 1 day after the session");
  });

  it("counts an hourly price over the length of a time", () => {
    const hourly = slotPayout(slot({ pricePerPerson: 20, ticketType: "paid", priceUnit: "hour", slotMinutes: 30 }));
    expect(hourly.perBooking).toBe(8);
    // Paid online per person: each person books a time of that length.
    expect(hourly.line).toBe("Great price €10 · Great's fee €2 · You receive €8 per person · paid out 1 day after the session");
  });

  it("says free, pay what you want and words plainly", () => {
    expect(slotPayout(slot({ ticketType: "free" })).line).toBe("Free: nothing to pay out");
    expect(slotPayout(slot({ ticketType: "pwyw" }), { onlinePayment: true }).line).toBe(
      "You receive what each person pays, minus Great's fee per person by amount: €2 up to €14.99, €4 up to €30, €6 above €30 · paid out 1 day after the session",
    );
    expect(slotPayout(slot({ ticketType: "paid", priceUnit: "different", priceNote: "A share" })).perBooking).toBeNull();
    expect(slotPayout(slot({ ticketType: "paid", pricePerPerson: 10, addons: [{ id: "c", name: "Coffee", price: 2.5 }] })).line)
      .toContain("add-ons: you get the full price");
  });

  it("says paid times are paid online now, and what still goes through the chat", () => {
    expect(slotPayout(slot({ pricePerPerson: 10, ticketType: "paid", priceUnit: "person" })).line).toBe(
      "Great price €10 · Great's fee €2 · You receive €8 per person · paid out 1 day after the session",
    );
    expect(slotPayout(slot({ pricePerPerson: 10, ticketType: "paid", priceUnit: "person" }), { onlinePayment: false }).line).toBe(
      "For now people pay you as agreed in the chat. Once online payment is on: Great price €10 · Great's fee €2 · You receive €8 per person · paid out 1 day after the session",
    );
    // One price for the whole time is agreed in the chat.
    expect(slotPayout(slot({ pricePerPerson: 80, ticketType: "paid", priceUnit: "slot" })).line).toBe("Paid as you agree in the chat");
    expect(slotPayout(slot({ ticketType: "free" })).line).toBe("Free: nothing to pay out");
  });

  it("says a minimum group is charged only once it is reached", () => {
    expect(slotPayout(slot({ pricePerPerson: 10, ticketType: "paid", priceUnit: "person", minPeople: 4 })).line).toBe(
      "Great price €10 · Great's fee €2 · You receive €8 per person · paid out 1 day after the session · charged only once the minimum is reached",
    );
  });
});
