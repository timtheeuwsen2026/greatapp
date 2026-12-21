import { describe, expect, it, vi } from "vitest";
import { bookings, experiences, venueSlotBookings, venueSlotEvents } from "@shared/schema";

// Point 122.2 and 122.3 on the server: the date a booking is made for, the
// booking cut-off, and what a change of a date or of the series does to the
// times people already booked and paid for.

vi.mock("../db", () => ({ db: {} }));
vi.mock("../storage", () => ({ storage: { addUserNotice: vi.fn(async () => undefined) } }));
vi.mock("../supabaseAuth", () => ({ isAuthenticated: vi.fn() }));
vi.mock("../mvg-scheduler", () => ({ processMVGSuccess: vi.fn() }));

const { slotTimeRefusal, slotTimeStillOpen } = await import("../venueSlotGate");
const { applySeriesPlan, planSeriesChange } = await import("../slotSeries");
const { slotTicket } = await import("../slotCheckout");

const reboot: any = {
  id: "reboot",
  venueId: "v1",
  title: "Hyrox class",
  weekdays: ["tue"],
  startTime: "18:00",
  endTime: "19:00",
  spots: 9,
  pricePerPerson: "20.00",
  walkInPrice: "25.00",
  currency: "EUR",
  openTo: ["bookings"],
  startsOn: "2026-12-22",
  repeatWeeks: 1,
  repeatForever: true,
  status: "published",
  ticketType: "paid",
  priceUnit: "person",
  slotMinutes: null,
  minPeople: null,
  addons: [],
  bookingCutoffHours: 2,
};

// Barcelona is UTC+1 in winter: 15:30 there is 14:30Z.
const at = (day: string, clock: string) => {
  const [hours, minutes] = clock.split(":").map(Number);
  return { day, clock, at: new Date(`${day}T${String(hours - 1).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:00Z`) };
};

describe("booking a time (122.2, 122.3)", () => {
  it("lets a time be booked until the cut-off, and not after", () => {
    expect(slotTimeRefusal(reboot, "2026-12-22", "18:00", { now: at("2026-12-22", "15:30") })).toBeNull();
    expect(slotTimeRefusal(reboot, "2026-12-22", "18:00", { now: at("2026-12-22", "16:30") }))
      .toBe("Bookings close 2 hours before the start. Pick another time.");
    expect(slotTimeStillOpen(reboot, "2026-12-22", "18:00", at("2026-12-22", "16:01"))).toBe(false);
    // Without a cut-off, until it starts.
    expect(slotTimeRefusal({ ...reboot, bookingCutoffHours: null }, "2026-12-22", "18:00", { now: at("2026-12-22", "17:59") })).toBeNull();
    expect(slotTimeRefusal({ ...reboot, bookingCutoffHours: null }, "2026-12-22", "18:00", { now: at("2026-12-22", "18:00") }))
      .toBe("That time has started. Pick another one.");
  });

  it("never books or takes payment for a day the venue closed", () => {
    const blockedDays = new Set(["2026-12-29"]);
    expect(slotTimeRefusal(reboot, "2026-12-29", "18:00", { now: at("2026-12-22", "10:00"), blockedDays }))
      .toBe("The venue is closed on Tue 29 Dec. Pick another date.");
    expect(slotTimeRefusal(reboot, "2027-01-05", "18:00", { now: at("2026-12-22", "10:00"), blockedDays })).toBeNull();
  });

  it("never books a cancelled date", () => {
    const exceptions = [{ day: "2026-12-29", status: "cancelled" }];
    expect(slotTimeRefusal(reboot, "2026-12-29", "18:00", { exceptions, now: at("2026-12-22", "10:00") }))
      .toBe("The venue cancelled Tue 29 Dec. Pick another date.");
  });

  it("books a changed date at its own time only", () => {
    const exceptions = [{ day: "2026-12-29", status: "changed", startTime: "19:00", endTime: "20:00" }];
    const now = at("2026-12-22", "10:00");
    expect(slotTimeRefusal(reboot, "2026-12-29", "18:00", { exceptions, now })).toBe("That time can't be booked. Pick another one.");
    expect(slotTimeRefusal(reboot, "2026-12-29", "19:00", { exceptions, now })).toBeNull();
  });

  it("refuses a date past the rolling window of a series with no end", () => {
    const now = at("2026-12-22", "10:00");
    expect(slotTimeRefusal(reboot, "2027-03-09", "18:00", { now })).toBeNull();
    expect(slotTimeRefusal(reboot, "2027-03-16", "18:00", { now })).toBe("That day can't be booked. Pick another one.");
  });
});

describe("changing a date or the series under bookings (122.2)", () => {
  const now = at("2026-12-22", "10:00");
  const booked = (day: string, start: string, held: number, link = true) => ({
    day,
    start,
    held,
    userIds: held ? ["koper1"] : [],
    link: link ? { id: `link-${day}-${start}`, experienceId: `event-${day}-${start}` } : null,
  });

  it("refuses spots below the people already booked", () => {
    const plan = planSeriesChange(
      { series: reboot, exceptions: [] },
      { series: reboot, exceptions: [{ day: "2026-12-29", status: "changed", spots: 3 }] },
      [booked("2026-12-29", "18:00", 5)],
      now,
    );
    expect(plan.problem).toBe("5 people booked 18:00 on Tue 29 Dec. Spots can't go below 5.");
  });

  it("moves a booked time with its date, and leaves the other weeks", () => {
    const plan = planSeriesChange(
      { series: reboot, exceptions: [] },
      { series: reboot, exceptions: [{ day: "2026-12-29", status: "changed", startTime: "19:00", endTime: "20:00" }] },
      [booked("2026-12-29", "18:00", 2), booked("2027-01-05", "18:00", 1)],
      now,
    );
    expect(plan.problem).toBeNull();
    expect(plan.moves.map((move) => [move.day, move.start, move.to.start, move.to.end])).toEqual([
      ["2026-12-29", "18:00", "19:00", "20:00"],
      ["2027-01-05", "18:00", "18:00", "19:00"],
    ]);
  });

  it("refuses a series change that drops a booked date, and lets go of an empty one", () => {
    const toThursday = { ...reboot, weekdays: ["thu"] };
    const refused = planSeriesChange({ series: reboot, exceptions: [] }, { series: toThursday, exceptions: [] }, [booked("2026-12-29", "18:00", 1)], now);
    expect(refused.problem).toBe("1 person booked Tue 29 Dec, 18:00. Keep that date in the slot, or cancel the date first.");
    const empty = planSeriesChange({ series: reboot, exceptions: [] }, { series: toThursday, exceptions: [] }, [booked("2026-12-29", "18:00", 0)], now);
    expect(empty.problem).toBeNull();
    expect(empty.drops.map((drop) => drop.link?.id)).toEqual(["link-2026-12-29-18:00"]);
  });

  it("leaves times that have started, and a cancelled date, alone", () => {
    const plan = planSeriesChange(
      { series: reboot, exceptions: [{ day: "2026-12-29", status: "cancelled" }] },
      { series: { ...reboot, spots: 1 }, exceptions: [{ day: "2026-12-29", status: "cancelled" }] },
      [booked("2026-12-15", "18:00", 9), booked("2026-12-29", "18:00", 9)],
      now,
    );
    expect(plan).toEqual({ problem: null, moves: [], drops: [] });
  });

  it("updates the hidden event for future buyers and moves the booked rows", async () => {
    const changedDate = { ...reboot, startTime: "19:00", endTime: "20:00", spots: 7, pricePerPerson: 15 };
    const plan = planSeriesChange(
      { series: reboot, exceptions: [] },
      { series: reboot, exceptions: [{ day: "2026-12-29", status: "changed", startTime: "19:00", endTime: "20:00", spots: 7, pricePerPerson: 15 }] },
      [booked("2026-12-29", "18:00", 2)],
      now,
    );
    expect(plan.problem).toBeNull();

    const calls: Array<{ op: string; table: unknown; values?: any }> = [];
    const oldTicket = { ...slotTicket(reboot, { start: "18:00", end: "19:00" }), soldCount: 2 };
    const rowsOf = (table: unknown) => {
      if (table === experiences) return [{ ticketSkus: [oldTicket], requireMinimumParticipants: false, mvgStatus: "pending" }];
      if (table === venueSlotBookings) return [{ id: "row-1" }, { id: "row-2" }];
      if (table === bookings) return [];
      return [];
    };
    const tx: any = {
      select: () => ({
        from: (table: unknown) => {
          const query: any = {
            where: () => query,
            limit: async () => rowsOf(table),
            then: (resolve: any, reject: any) => Promise.resolve(rowsOf(table)).then(resolve, reject),
          };
          return query;
        },
      }),
      update: (table: unknown) => ({ set: (values: any) => ({ where: async () => { calls.push({ op: "update", table, values }); } }) }),
      delete: (table: unknown) => ({ where: async () => { calls.push({ op: "delete", table }); } }),
    };
    await applySeriesPlan(tx, "reboot", plan, { name: "Reboot Bruc", coverImageUrl: null });

    const links = calls.filter((call) => call.table === venueSlotEvents).map((call) => call.values.startTime);
    expect(links).toEqual(["~0", "19:00"]);
    const rows = calls.find((call) => call.table === venueSlotBookings);
    expect(rows?.values).toMatchObject({ startTime: "19:00", endTime: "20:00" });
    const event = calls.find((call) => call.table === experiences)?.values;
    expect(event).toMatchObject({ startTime: "19:00", endTime: "20:00", price: "15.00", pricePerPerson: "15.00", maxParticipants: 7 });
    expect(event.ticketSkus[0]).toMatchObject({ id: "slot", ticketName: "19:00 to 20:00", pricePerPerson: 15, ticketCapacity: 7, soldCount: 2 });
    // The bookings already made move with the time: their ticket (shown in My
    // bookings, at check-in and on the order sheet) says the new time.
    expect(calls.find((call) => call.table === bookings)?.values).toEqual({ ticketName: "19:00 to 20:00" });
    expect(plan.moves[0].date).toMatchObject(changedDate);
  });

  it("cancels the hidden event of a time it lets go, so a payment still on its way is refunded", async () => {
    // Nobody holds a spot on Tue 29 Dec, but a checkout for it may still be open.
    const toThursday = { ...reboot, weekdays: ["thu"] };
    const plan = planSeriesChange({ series: reboot, exceptions: [] }, { series: toThursday, exceptions: [] }, [booked("2026-12-29", "18:00", 0)], now);
    const calls: Array<{ op: string; table: unknown; values?: any }> = [];
    const tx: any = {
      select: () => ({ from: () => { const query: any = { where: () => query, limit: async () => [] }; return query; } }),
      update: (table: unknown) => ({ set: (values: any) => ({ where: async () => { calls.push({ op: "update", table, values }); } }) }),
      delete: (table: unknown) => ({ where: async () => { calls.push({ op: "delete", table }); } }),
    };
    await applySeriesPlan(tx, "reboot", plan, { name: "Reboot Bruc", coverImageUrl: null });
    expect(calls.find((call) => call.op === "delete")?.table).toBe(venueSlotEvents);
    const event = calls.find((call) => call.table === experiences)?.values;
    expect(event).toMatchObject({ status: "cancelled", cancelledAt: expect.any(Date), archivedAt: expect.any(Date) });
  });
});
