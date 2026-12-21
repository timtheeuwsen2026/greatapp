import { describe, expect, it } from "vitest";
import { cityClock, cityToday, upcomingSlotDates } from "./venueOpenSlots";

/**
 * Slot times are offered by the city's day and clock, as the server checks a
 * booking, not the reader's own (21 Dec test: a viewer at UTC+5 missed a
 * 19:55 Barcelona class at 19:48 Barcelona time).
 */
describe("the slots' city day and clock", () => {
  it("is Barcelona's time, whatever the reader's time zone", () => {
    const at = new Date("2026-12-21T18:48:00Z");
    expect(cityToday(at)).toBe("2026-12-21");
    expect(cityClock(at)).toBe("19:48");
  });

  it("turns the day at Barcelona's midnight", () => {
    const at = new Date("2026-12-21T23:30:00Z");
    expect(cityToday(at)).toBe("2026-12-22");
    expect(cityClock(at)).toBe("00:30");
  });

  it("offers a class that hasn't begun in Barcelona", () => {
    const at = new Date("2026-12-21T18:48:00Z");
    const slot: any = {
      id: "s1", venueId: "v1", title: "Check-in test", weekdays: ["mon"], startTime: "19:55", endTime: "20:55",
      spots: 5, pricePerPerson: 10, currency: "EUR", openTo: ["bookings"], startsOn: "2026-12-21", repeatWeeks: 1, status: "published",
    };
    const dates = upcomingSlotDates([slot], cityToday(at), 3, cityClock(at));
    expect(dates.map((entry) => entry.day)).toContain("2026-12-21");
  });
});
