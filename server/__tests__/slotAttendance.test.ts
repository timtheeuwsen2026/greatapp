import { beforeEach, describe, expect, it, vi } from "vitest";
import { routeFunction, routeResponse } from "../../tests/routeHarness";
import { isAttendanceStatus, summariseEventAttendance } from "@shared/attendance";
import { normalizeTicketQuantity } from "@shared/ticketDeduction";

/**
 * Check-in and no-show by the venue of a slot (Tim, 122.7). A slot time is a
 * hidden event; its venue may mark its own guests and open their check-in
 * list, without getting into any other event. A no-show only changes the
 * attendance columns: nothing about money moves, so it is paid out like any
 * booking and never refunded (122.8).
 */

const database = vi.hoisted(() => ({ update: vi.fn(), select: vi.fn() }));
vi.mock("../db", () => ({ db: database }));
const { DatabaseStorage } = await import("../storage");
const { slotAttendanceRefusalFor, slotGuestTimes, venueOwnsSlotEvent } = await import("../slotGuests");

const SLOT_EVENT = { id: "exp-slot", creatorId: "someone-else", linkedVenueId: "bruc", title: "Strength class" };
const OTHER_EVENT = { id: "exp-event", creatorId: "organiser", linkedVenueId: "bruc", title: "Sunday run" };
const BOOKINGS: Record<string, any> = {
  "b-slot": { id: "b-slot", experienceId: "exp-slot", userId: "ana", status: "confirmed", ticketQuantity: 1 },
  "b-event": { id: "b-event", experienceId: "exp-event", userId: "ana", status: "confirmed", ticketQuantity: 1 },
};

function deps(userId: string) {
  const markBookingAttendance = vi.fn(async (id: string, status: string) => ({ id, attendanceStatus: status }));
  return {
    markBookingAttendance,
    deps: {
      resolveCurrentUserId: () => userId,
      isAttendanceStatus,
      summariseEventAttendance,
      normalizeTicketQuantity,
      isActiveParticipantBooking: (status: string) => status === "confirmed",
      checkIsAdmin: async () => false,
      // Rosa owns the venue of the slot behind exp-slot, and nothing else.
      venueOwnsSlotEvent: async (user: string, experienceId: string) => user === "rosa" && experienceId === "exp-slot",
      // The class has started, unless a test says otherwise.
      slotAttendanceRefusalFor: async () => null,
      storage: {
        getBooking: async (id: string) => BOOKINGS[id],
        getExperience: async (id: string) => (id === "exp-slot" ? SLOT_EVENT : id === "exp-event" ? OTHER_EVENT : undefined),
        getBookingsByExperience: async (id: string) => Object.values(BOOKINGS).filter((b) => b.experienceId === id),
        getUser: async () => ({ firstName: "Ana", lastName: "García" }),
        markBookingAttendance,
      },
    },
  };
}

describe("the venue marks its slot guests", () => {
  it("may mark a guest of its own slot time no-show, and back", async () => {
    const { deps: d, markBookingAttendance } = deps("rosa");
    const handler = routeFunction("/api/bookings/:id/attendance", d, "patch");
    const res = routeResponse();
    await handler({ params: { id: "b-slot" }, body: { status: "no_show" } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ bookingId: "b-slot", attendanceStatus: "no_show" });
    expect(markBookingAttendance).toHaveBeenCalledWith("b-slot", "no_show", "organiser");
    const undo = routeResponse();
    await handler({ params: { id: "b-slot" }, body: { status: "unknown" } }, undo);
    expect(undo.statusCode).toBe(200);
    expect(markBookingAttendance).toHaveBeenLastCalledWith("b-slot", "unknown", "organiser");
  });

  it("is refused for an organiser's event at the same venue", async () => {
    const { deps: d, markBookingAttendance } = deps("rosa");
    const handler = routeFunction("/api/bookings/:id/attendance", d, "patch");
    const res = routeResponse();
    await handler({ params: { id: "b-event" }, body: { status: "attended" } }, res);
    expect(res.statusCode).toBe(403);
    expect(markBookingAttendance).not.toHaveBeenCalled();
  });

  it("opens the check-in list of its slot time only", async () => {
    const { deps: d } = deps("rosa");
    const handler = routeFunction("/api/experiences/:id/check-in", d, "get");
    const own = routeResponse();
    await handler({ params: { id: "exp-slot" } }, own);
    expect(own.statusCode).toBe(200);
    expect(own.body.attendees).toEqual([expect.objectContaining({ bookingId: "b-slot", name: "Ana García" })]);
    const other = routeResponse();
    await handler({ params: { id: "exp-event" } }, other);
    expect(other.statusCode).toBe(403);
  });

  it("still lets the organiser mark their own event", async () => {
    const { deps: d, markBookingAttendance } = deps("organiser");
    const handler = routeFunction("/api/bookings/:id/attendance", d, "patch");
    const res = routeResponse();
    await handler({ params: { id: "b-event" }, body: { status: "attended" } }, res);
    expect(res.statusCode).toBe(200);
    expect(markBookingAttendance).toHaveBeenCalledWith("b-event", "attended", "organiser");
  });
});

describe("marking a slot guest before the class", () => {
  it("is refused, and nothing is written", async () => {
    const { deps: d, markBookingAttendance } = deps("rosa");
    const refusal = vi.fn(async (_id: string, status: string) => (status === "no_show" ? "A no-show can be marked once the class has started." : null));
    const handler = routeFunction("/api/bookings/:id/attendance", { ...d, slotAttendanceRefusalFor: refusal }, "patch");
    const res = routeResponse();
    await handler({ params: { id: "b-slot" }, body: { status: "no_show" } }, res);
    expect(res.statusCode).toBe(409);
    expect(res.body).toEqual({ message: "A no-show can be marked once the class has started." });
    expect(refusal).toHaveBeenCalledWith("exp-slot", "no_show");
    expect(markBookingAttendance).not.toHaveBeenCalled();
  });

  it("goes by the time's own day and start in the venue's city", async () => {
    const step: any = { from: () => step, innerJoin: () => step, where: () => step, limit: async () => [{ day: "2026-12-23", startTime: "19:00", city: "Barcelona" }] };
    database.select.mockReturnValue(step);
    // 19:00 in Barcelona is 18:00 UTC: check-in from 17:00 UTC, no-show from 18:00 UTC.
    expect(await slotAttendanceRefusalFor("exp-slot", "no_show", new Date("2026-12-21T18:00:00Z"))).not.toBeNull();
    expect(await slotAttendanceRefusalFor("exp-slot", "attended", new Date("2026-12-23T16:59:00Z"))).not.toBeNull();
    expect(await slotAttendanceRefusalFor("exp-slot", "attended", new Date("2026-12-23T17:00:00Z"))).toBeNull();
    expect(await slotAttendanceRefusalFor("exp-slot", "no_show", new Date("2026-12-23T18:00:00Z"))).toBeNull();
    expect(await slotAttendanceRefusalFor("exp-slot", "unknown", new Date("2026-12-01T10:00:00Z"))).toBeNull();
    // Any other event: no slot time, no limit here.
    step.limit = async () => [];
    expect(await slotAttendanceRefusalFor("exp-event", "no_show", new Date("2026-12-01T10:00:00Z"))).toBeNull();
  });
});

describe("whether an account owns the venue of a slot time", () => {
  beforeEach(() => database.select.mockReset());

  const answer = (rows: any[]) => {
    const step: any = { from: () => step, innerJoin: () => step, where: () => step, limit: async () => rows };
    database.select.mockReturnValue(step);
  };

  it("is the venue's owner for a slot time, nobody for any other event", async () => {
    answer([{ owner: "rosa" }]);
    expect(await venueOwnsSlotEvent("rosa", "exp-slot")).toBe(true);
    expect(await venueOwnsSlotEvent("marc", "exp-slot")).toBe(false);
    answer([]);
    expect(await venueOwnsSlotEvent("rosa", "exp-event")).toBe(false);
    expect(await venueOwnsSlotEvent(null, "exp-slot")).toBe(false);
  });
});

describe("a no-show and the money", () => {
  it("only writes attendance: no status, amount, refund or payout column", async () => {
    let written: Record<string, unknown> = {};
    database.update.mockReturnValue({
      set: (values: Record<string, unknown>) => {
        written = values;
        return { where: () => ({ returning: async () => [{ id: "b-slot", ...values }] }) };
      },
    });
    const storage = new DatabaseStorage();
    const updated = await storage.markBookingAttendance("b-slot", "no_show", "organiser");
    expect(updated?.attendanceStatus).toBe("no_show");
    expect(Object.keys(written).sort()).toEqual(["attendanceMarkedAt", "attendanceSource", "attendanceStatus"]);
  });
});

describe("the guest list of a date", () => {
  const guest = (overrides: Record<string, any>) => ({
    slotId: "slot-1", slotTitle: "Strength class", day: "2027-01-08", startTime: "18:00", endTime: "19:00",
    experienceId: "exp-slot", bookingId: "b-1", slotBookingId: null, userId: "ana",
    person: { firstName: "Ana", lastName: "García", email: "ana@example.test" },
    people: 1, status: "booked", attendance: "unknown", ticketName: "18:00 to 19:00", addons: [], amount: 20, test: false,
    bookedAt: new Date("2027-01-02T10:00:00Z"), changedAt: null,
    ...overrides,
  });

  it("groups by time, booked first, with full name, email, counts and the QR check-in", () => {
    const times = slotGuestTimes([
      guest({ bookingId: "b-late", startTime: "19:00", endTime: "20:00", experienceId: "exp-19" }),
      guest({ bookingId: "b-gone", status: "cancelled_kept", bookedAt: new Date("2027-01-01T10:00:00Z") }),
      guest({ bookingId: "b-2", people: 2, attendance: "attended", person: { firstName: "Marc", lastName: "Puig", email: "marc@example.test" }, addons: [{ name: "Protein shake", quantity: 1 }] }),
      guest({ bookingId: "b-3", attendance: "no_show", bookedAt: new Date("2027-01-03T10:00:00Z") }),
    ] as any);
    expect(times.map((time) => time.startTime)).toEqual(["18:00", "19:00"]);
    const [six] = times;
    expect(six.checkInPath).toBe("/events/exp-slot/check-in");
    expect(six.counts).toEqual({ booked: 3, checkedIn: 2, noShow: 1 });
    expect(six.guests.map((g) => g.bookingId)).toEqual(["b-2", "b-3", "b-gone"]);
    expect(six.guests[0]).toMatchObject({ name: "Marc Puig", email: "marc@example.test", people: 2, addons: "Protein shake × 1", attendance: "attended", statusLabel: "Booked" });
    expect(six.guests[2]).toMatchObject({ status: "cancelled_kept", statusLabel: "Cancelled, no refund" });
  });
});
