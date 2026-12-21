import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The venue cancels a date of a slot (Tim, 122.4): everyone on that date is
 * refunded in full, whatever the policy, the date is written as cancelled,
 * and every other date is left alone. Taking a slot down, or blocking a day,
 * with people booked does the same once the venue confirms.
 *
 * The database is an in-memory set of tables: drizzle's where helpers are
 * replaced by predicates the fake evaluates, so a query only sees the rows it
 * really asks for. Refunding a hidden event is cancelEventAndRefund's job
 * (tested in eventCancellation.test.ts); here it is recorded.
 */

const memory = vi.hoisted(() => ({
  tables: new Map<any, any[]>(),
  keys: new Map<any, string>(),
  nextId: 1,
}));

vi.mock("drizzle-orm", async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    eq: (col: any, val: any) => ({ op: "eq", col, val }),
    and: (...preds: any[]) => ({ op: "and", preds: preds.filter(Boolean) }),
    inArray: (col: any, vals: any[]) => ({ op: "in", col, vals }),
    isNull: (col: any) => ({ op: "null", col }),
    gte: (col: any, val: any) => ({ op: "gte", col, val }),
    lte: (col: any, val: any) => ({ op: "lte", col, val }),
  };
});

vi.mock("../db", () => {
  const keyOf = (col: any) => {
    const key = memory.keys.get(col);
    if (!key) throw new Error("Unknown column in the fake database");
    return key;
  };
  const test = (pred: any, row: any): boolean => {
    if (!pred) return true;
    switch (pred.op) {
      case "and": return pred.preds.every((p: any) => test(p, row));
      case "eq": return row[keyOf(pred.col)] === pred.val;
      case "in": return pred.vals.includes(row[keyOf(pred.col)]);
      case "null": return row[keyOf(pred.col)] == null;
      case "gte": return row[keyOf(pred.col)] >= pred.val;
      case "lte": return row[keyOf(pred.col)] <= pred.val;
      default: throw new Error(`Unknown operator ${pred.op}`);
    }
  };
  const result = (rows: () => any[]) => {
    const q: any = {
      limit: () => q,
      for: () => q,
      returning: () => q,
      onConflictDoNothing: () => q,
      then: (resolve: any, reject: any) => Promise.resolve().then(rows).then(resolve, reject),
    };
    return q;
  };
  const rowsOf = (table: any) => {
    if (!memory.tables.has(table)) memory.tables.set(table, []);
    return memory.tables.get(table)!;
  };
  const db: any = {
    select: (fields?: Record<string, any>) => ({
      from: (table: any) => {
        const run = (pred?: any) => rowsOf(table)
          .filter((row) => test(pred, row))
          .map((row) => (fields ? Object.fromEntries(Object.entries(fields).map(([name, col]) => [name, row[keyOf(col)]])) : { ...row }));
        return Object.assign(result(() => run()), { where: (pred: any) => result(() => run(pred)) });
      },
    }),
    update: (table: any) => ({
      set: (values: any) => ({
        where: (pred: any) => {
          const hit = rowsOf(table).filter((row) => test(pred, row));
          hit.forEach((row) => Object.assign(row, values));
          return result(() => hit.map((row) => ({ ...row })));
        },
      }),
    }),
    insert: (table: any) => ({
      values: (values: any) => {
        const row = { id: `row-${memory.nextId++}`, ...values };
        rowsOf(table).push(row);
        return result(() => [{ ...row }]);
      },
    }),
    delete: (table: any) => ({
      where: (pred: any) => {
        const kept = rowsOf(table).filter((row) => !test(pred, row));
        memory.tables.set(table, kept);
        return result(() => []);
      },
    }),
    transaction: async (run: any) => run(db),
  };
  return { db };
});

const refunds = vi.hoisted(() => ({ calls: [] as Array<{ experienceId: string; reason: string }> }));
vi.mock("../eventCancellation", () => ({
  cancelEventAndRefund: vi.fn(async (experienceId: string, reason: string, options: any = {}) => {
    refunds.calls.push({ experienceId, reason });
    const schema = await import("@shared/schema");
    const rows = (memory.tables.get(schema.bookings) ?? []).filter((row) => row.experienceId === experienceId
      && ((!row.cancelledAt && row.status !== "cancelled") || (row.keepPaymentOnCancel && row.depositStatus !== "refunded")));
    for (const booking of rows) {
      Object.assign(booking, { status: "cancelled", depositStatus: "refunded", keepPaymentOnCancel: false, cancelledAt: new Date() });
      await options.notifyBuyer?.({
        booking, buyer: { email: `${booking.userId}@example.test`, firstName: booking.userId }, paid: true, held: false,
        amountLabel: `€${Number(booking.amount).toFixed(2)}`,
      });
    }
    return { ok: true, refunded: rows.length, freeCancelled: 0, failed: [] };
  }),
}));

const emails = vi.hoisted(() => ({ participant: [] as any[], venue: [] as any[] }));
vi.mock("../slotCancellationEmails", () => ({
  slotWhenLine: (day: string, start: string, end?: string | null) => `${day}, ${start}${end ? ` to ${end}` : ""}`,
  slotVenueContact: async () => ({
    slot: { id: "slot-1", title: "Hyrox class", startTime: "18:00", endTime: "19:00", currency: "EUR" },
    venue: { id: "reboot", name: "Reboot Bruc", createdBy: "venue-owner" },
    email: "hola@reboot.test",
    firstName: "Rosa",
  }),
  sendSlotDateCancelledParticipantEmail: async (opts: any) => { emails.participant.push(opts); return { success: true }; },
  sendSlotDateCancelledVenueEmail: async (opts: any) => { emails.venue.push(opts); return { success: true }; },
}));
vi.mock("../storage", () => ({ storage: { addUserNotice: vi.fn(async () => {}) } }));
vi.mock("../slotBookings", () => ({ cityNow: () => ({ day: "2026-12-21", clock: "11:00" }) }));
vi.mock("../supabaseAuth", () => ({ isAuthenticated: () => undefined }));

const { getTableColumns } = await import("drizzle-orm");
const schema = await import("@shared/schema");
const { cancelSlotDate, withdrawSlotGuard, blockDaysGuard, slotDateStarted, slotDateCancelledSummary, tellVenueOfBookedClosedDays } = await import("../slotDateCancellation");
const { reopenSlotEvent } = await import("../slotEventRetire");

for (const table of [schema.bookings, schema.users, schema.venueOpenSlots, schema.venueOpenSlotDates, schema.venueSlotBookings, schema.venueSlotEvents, schema.experiences, schema.venues]) {
  for (const [key, column] of Object.entries(getTableColumns(table))) memory.keys.set(column, key);
}

// Reboot Bruc, a weekly Thursday 18:00 class (Mon 21 Dec 2026 today).
const SLOT = {
  id: "slot-1", venueId: "reboot", title: "Hyrox class", weekdays: ["thu"], startsOn: "2026-12-17", repeatWeeks: 12,
  startTime: "18:00", endTime: "19:00", spots: 9, currency: "EUR", status: "published",
};

function paidBooking(id: string, userId: string, experienceId: string, extra: Record<string, unknown> = {}) {
  return {
    id, userId, experienceId, status: "fully_paid", cancelledAt: null, amount: "16.00", ticketQuantity: 1,
    stripePaymentIntentId: `pi_${id}`, depositStatus: null, keepPaymentOnCancel: false, testPayment: false, ...extra,
  };
}

function load() {
  memory.tables.clear();
  memory.tables.set(schema.venueOpenSlots, [{ ...SLOT }]);
  memory.tables.set(schema.users, [
    { id: "koper1", firstName: "Koper", lastName: "One", email: "koper1@example.test" },
    { id: "koper2", firstName: "Koper", lastName: "Two", email: "koper2@example.test" },
    { id: "koper3", firstName: "Koper", lastName: "Three", email: "koper3@example.test" },
  ]);
  memory.tables.set(schema.venueSlotEvents, [
    { id: "link-17", slotId: "slot-1", day: "2026-12-17", startTime: "18:00", experienceId: "exp-17" },
    { id: "link-24", slotId: "slot-1", day: "2026-12-24", startTime: "18:00", experienceId: "exp-24" },
    { id: "link-31", slotId: "slot-1", day: "2026-12-31", startTime: "18:00", experienceId: "exp-31" },
  ]);
  memory.tables.set(schema.bookings, [
    paidBooking("b-17", "koper1", "exp-17"),
    // koper1 cancelled the 24th without a refund; koper2 is still booked.
    paidBooking("b-24-kept", "koper1", "exp-24", { status: "cancelled", cancelledAt: new Date("2026-12-20T10:00:00Z"), keepPaymentOnCancel: true }),
    paidBooking("b-24", "koper2", "exp-24"),
    paidBooking("b-31", "koper3", "exp-31"),
  ]);
  memory.tables.set(schema.venueSlotBookings, [
    { id: "sb-24", slotId: "slot-1", day: "2026-12-24", startTime: "18:00", status: "confirmed", bookingId: "b-24", experienceId: "exp-24", userId: "koper2", people: 1 },
    { id: "sb-31", slotId: "slot-1", day: "2026-12-31", startTime: "18:00", status: "confirmed", bookingId: "b-31", experienceId: "exp-31", userId: "koper3", people: 1 },
  ]);
  memory.tables.set(schema.venueOpenSlotDates, []);
}

const rows = (table: any) => memory.tables.get(table) ?? [];
const { db: memoryDb } = (await import("../db")) as any;
const booking = (id: string) => rows(schema.bookings).find((row) => row.id === id);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-21T10:00:00Z"));
  refunds.calls = [];
  emails.participant = [];
  emails.venue = [];
  load();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the venue cancels one date", () => {
  it("refunds everyone on that date, writes the date as cancelled, and leaves the other dates alone", async () => {
    const result = await cancelSlotDate({ slotId: "slot-1", day: "2026-12-24", actorId: "venue-owner", reason: "Coach is ill", why: "venue" });

    expect(refunds.calls).toEqual([{ experienceId: "exp-24", reason: "Cancelled by the venue: Coach is ill" }]);
    expect(result).toMatchObject({ ok: true, refunded: 2, failed: [] });
    expect(booking("b-24")).toMatchObject({ status: "cancelled", depositStatus: "refunded" });
    // Cancelled earlier without a refund: the venue is not paid for a date it called off, so it is refunded too.
    expect(booking("b-24-kept")).toMatchObject({ depositStatus: "refunded", keepPaymentOnCancel: false });
    // Other dates untouched.
    expect(booking("b-31")).toMatchObject({ status: "fully_paid", depositStatus: null });
    expect(booking("b-17")).toMatchObject({ status: "fully_paid" });
    expect(rows(schema.venueSlotBookings).find((row) => row.id === "sb-31")?.status).toBe("confirmed");
    expect(rows(schema.venueSlotBookings).find((row) => row.id === "sb-24")?.status).toBe("cancelled");

    expect(rows(schema.venueOpenSlotDates)).toEqual([
      expect.objectContaining({ slotId: "slot-1", day: "2026-12-24", status: "cancelled", cancelledBy: "venue-owner", reason: "Coach is ill", cancelledAt: expect.any(Date) }),
    ]);

    // Each person: cancelled by the venue, full refund.
    expect(emails.participant.map((email) => [email.to, email.outcome])).toEqual([
      ["koper1@example.test", "refunded"],
      ["koper2@example.test", "refunded"],
    ]);
    expect(emails.participant[0]).toMatchObject({ title: "Hyrox class", venueName: "Reboot Bruc", when: "2026-12-24, 18:00", reason: "Coach is ill" });
    // The venue's confirmation lists who was booked, and who is refunded after cancelling without a refund.
    expect(emails.venue).toEqual([expect.objectContaining({
      to: "hola@reboot.test", why: "venue", failed: 0,
      people: [{ name: "Koper Two", people: 1, outcome: "refunded" }],
      kept: [{ name: "Koper One", people: 1 }],
    })]);
    const { storage } = await import("../storage");
    expect(storage.addUserNotice).toHaveBeenCalledWith(expect.objectContaining({
      userId: "venue-owner",
      body: "2026-12-24, 18:00 to 19:00. 1 booked, all refunded in full and told. 1 who cancelled earlier without a refund is refunded too.",
    }));
  });

  it("marks a date nobody booked as cancelled, refunding nothing", async () => {
    const result = await cancelSlotDate({ slotId: "slot-1", day: "2027-01-07", actorId: "venue-owner", why: "venue" });
    expect(refunds.calls).toEqual([]);
    expect(result).toMatchObject({ refunded: 0, freeCancelled: 0, people: [] });
    expect(rows(schema.venueOpenSlotDates)).toEqual([expect.objectContaining({ day: "2027-01-07", status: "cancelled" })]);
    expect(emails.venue[0].people).toEqual([]);
  });

  it("cancels free bookings on the date and tells the people", async () => {
    rows(schema.venueSlotBookings).push({ id: "free-24", slotId: "slot-1", day: "2026-12-24", startTime: "18:00", status: "confirmed", bookingId: null, experienceId: null, userId: "koper3", people: 2 });
    const result = await cancelSlotDate({ slotId: "slot-1", day: "2026-12-24", actorId: "venue-owner", why: "venue" });
    expect(rows(schema.venueSlotBookings).find((row) => row.id === "free-24")?.status).toBe("cancelled");
    expect(result.freeCancelled).toBe(1);
    expect(emails.participant.find((email) => email.to === "koper3@example.test")).toMatchObject({ outcome: "cancelled", bookingKey: "free:free-24" });
  });

  it("can be pressed again: the date row is updated, not doubled, and keeps when it was first cancelled", async () => {
    await cancelSlotDate({ slotId: "slot-1", day: "2026-12-24", actorId: "venue-owner", why: "venue" });
    const first = rows(schema.venueOpenSlotDates)[0].cancelledAt;
    vi.setSystemTime(new Date("2026-12-21T12:00:00Z"));
    await cancelSlotDate({ slotId: "slot-1", day: "2026-12-24", actorId: "admin", why: "venue" });
    expect(rows(schema.venueOpenSlotDates)).toHaveLength(1);
    expect(rows(schema.venueOpenSlotDates)[0]).toMatchObject({ status: "cancelled", cancelledAt: first, cancelledBy: "venue-owner" });
  });

  it("tells the venue the time the date had, when the venue had moved it", async () => {
    // Edit this date moved the 24th to 19:00–20:00 before it was cancelled.
    rows(schema.venueOpenSlotDates).push({ id: "d-24", slotId: "slot-1", day: "2026-12-24", status: "changed", startTime: "19:00", endTime: "20:00", cancelledAt: null, cancelledBy: null, reason: null });
    await cancelSlotDate({ slotId: "slot-1", day: "2026-12-24", actorId: "venue-owner", why: "venue" });
    expect(emails.venue[0].when).toBe("2026-12-24, 19:00 to 20:00");
  });

  it("turns a date the venue had changed into a cancelled one", async () => {
    rows(schema.venueOpenSlotDates).push({ id: "d-24", slotId: "slot-1", day: "2026-12-24", status: "changed", startTime: "19:00", cancelledAt: null, cancelledBy: null, reason: null });
    await cancelSlotDate({ slotId: "slot-1", day: "2026-12-24", actorId: "venue-owner", why: "venue" });
    expect(rows(schema.venueOpenSlotDates)).toEqual([expect.objectContaining({ id: "d-24", status: "cancelled", startTime: "19:00", cancelledBy: "venue-owner" })]);
  });
});

describe("taking a slot down with people booked", () => {
  it("first lists the coming dates and the people, and changes nothing", async () => {
    const answer = await withdrawSlotGuard("slot-1", "venue-owner", false);
    expect(answer?.status).toBe(409);
    expect(answer?.body).toMatchObject({ code: "slot_has_bookings", people: 2 });
    const affected = (answer?.body as any).affected;
    expect(affected.map((date: any) => date.day)).toEqual(["2026-12-24", "2026-12-31"]);
    expect(affected[0].people).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "Koper Two", status: "booked", paid: true, amountLabel: "€16.00" }),
      expect.objectContaining({ name: "Koper One", status: "kept" }),
    ]));
    expect(refunds.calls).toEqual([]);
    expect(rows(schema.venueOpenSlotDates)).toEqual([]);
  });

  it("lists a date the venue moved with its own time", async () => {
    rows(schema.venueOpenSlotDates).push({ id: "d-24", slotId: "slot-1", day: "2026-12-24", status: "changed", startTime: "19:00", endTime: "20:00", cancelledAt: null, cancelledBy: null, reason: null });
    const answer = await withdrawSlotGuard("slot-1", "venue-owner", false);
    const affected = (answer?.body as any).affected;
    expect(affected.map((date: any) => date.when)).toEqual(["2026-12-24, 19:00 to 20:00", "2026-12-31, 18:00 to 19:00"]);
  });

  it("once confirmed, cancels and refunds every coming date, and leaves the past alone", async () => {
    const answer = await withdrawSlotGuard("slot-1", "venue-owner", true);
    expect(answer).toBeNull();
    expect(refunds.calls.map((call) => call.experienceId)).toEqual(["exp-24", "exp-31"]);
    expect(booking("b-24")).toMatchObject({ status: "cancelled", depositStatus: "refunded" });
    expect(booking("b-31")).toMatchObject({ status: "cancelled", depositStatus: "refunded" });
    expect(booking("b-17")).toMatchObject({ status: "fully_paid" });
    expect(rows(schema.venueOpenSlotDates).map((row) => [row.day, row.status])).toEqual([
      ["2026-12-24", "cancelled"],
      ["2026-12-31", "cancelled"],
    ]);
    expect(emails.venue.every((email) => email.why === "withdrawn")).toBe(true);
  });

  it("goes ahead at once when nobody is booked", async () => {
    memory.tables.set(schema.bookings, []);
    memory.tables.set(schema.venueSlotBookings, []);
    expect(await withdrawSlotGuard("slot-1", "venue-owner", false)).toBeNull();
    expect(rows(schema.venueOpenSlotDates)).toEqual([]);
  });
});

describe("hidden events of times nobody is booked on, when the slot is taken down or the day closed", () => {
  // A checkout was opened for the 7th and not paid (yet): its hidden event exists, nobody holds a spot.
  function openCheckout() {
    rows(schema.venueSlotEvents).push({ id: "link-07", slotId: "slot-1", day: "2027-01-07", startTime: "18:00", experienceId: "exp-07" });
    memory.tables.set(schema.experiences, [
      { id: "exp-07", status: "approved", cancelledAt: null, archivedAt: null },
      { id: "exp-24", status: "approved", cancelledAt: null, archivedAt: null },
    ]);
  }
  const event = (id: string) => rows(schema.experiences).find((row) => row.id === id);

  it("lets them go and cancels them, so a payment that still finishes is refunded", async () => {
    openCheckout();
    expect(await withdrawSlotGuard("slot-1", "venue-owner", true)).toBeNull();
    expect(rows(schema.venueSlotEvents).find((row) => row.id === "link-07")).toBeUndefined();
    expect(event("exp-07")).toMatchObject({ status: "cancelled", cancellationReason: "The venue took this slot down", archivedAt: expect.any(Date) });
    // The dates with people were cancelled with their refunds, and keep their link for the guest list.
    expect(rows(schema.venueSlotEvents).find((row) => row.id === "link-24")).toBeTruthy();
  });

  it("does so too when nobody at all is booked", async () => {
    memory.tables.set(schema.bookings, []);
    memory.tables.set(schema.venueSlotBookings, []);
    openCheckout();
    expect(await withdrawSlotGuard("slot-1", "venue-owner", false)).toBeNull();
    expect(event("exp-07")?.status).toBe("cancelled");
    expect(refunds.calls).toEqual([]);
  });

  it("only on the days closed, and not before the venue confirms who is cancelled", async () => {
    openCheckout();
    const unconfirmed = await blockDaysGuard("reboot", new Date("2026-12-24T00:00:00Z"), new Date("2027-01-07T00:00:00Z"), "venue-owner", false);
    expect(unconfirmed?.status).toBe(409);
    expect(event("exp-07")?.status).toBe("approved");
    // Closing only the 7th: its empty time goes, the 24th is not touched.
    expect(await blockDaysGuard("reboot", new Date("2027-01-07T00:00:00Z"), new Date("2027-01-07T00:00:00Z"), "venue-owner", false)).toBeNull();
    expect(event("exp-07")).toMatchObject({ status: "cancelled", cancellationReason: "The venue closed this day" });
    expect(event("exp-24")?.status).toBe("approved");
  });

  it("keeps a date the venue had already cancelled, so its guests and calendar entry stay", async () => {
    openCheckout();
    await cancelSlotDate({ slotId: "slot-1", day: "2026-12-24", actorId: "venue-owner", why: "venue" });
    expect(await withdrawSlotGuard("slot-1", "venue-owner", true)).toBeNull();
    expect(rows(schema.venueSlotEvents).find((row) => row.id === "link-24")).toBeTruthy();
    expect(await blockDaysGuard("reboot", new Date("2026-12-24T00:00:00Z"), new Date("2026-12-24T00:00:00Z"), "venue-owner", false)).toBeNull();
    expect(rows(schema.venueSlotEvents).find((row) => row.id === "link-24")).toBeTruthy();
  });

  it("keeps a time people booked and cancelled before, with its event cancelled, and opens it again when booked again", async () => {
    openCheckout();
    rows(schema.bookings).push(paidBooking("b-07", "koper2", "exp-07", { status: "cancelled", cancelledAt: new Date("2026-12-20T10:00:00Z"), depositStatus: "refunded" }));
    expect(await blockDaysGuard("reboot", new Date("2027-01-07T00:00:00Z"), new Date("2027-01-07T00:00:00Z"), "venue-owner", false)).toBeNull();
    expect(rows(schema.venueSlotEvents).find((row) => row.id === "link-07")).toBeTruthy();
    expect(event("exp-07")).toMatchObject({ status: "cancelled", cancellationReason: "The venue closed this day", archivedAt: null });

    // The day is open again and someone books 18:00: the same event takes the booking.
    expect(await reopenSlotEvent(memoryDb, "exp-07")).toBe(true);
    expect(event("exp-07")).toMatchObject({ status: "approved", cancelledAt: null, cancellationReason: null });
  });

  it("does not open again an event whose minimum group failed", async () => {
    memory.tables.set(schema.experiences, [{ id: "exp-07", status: "cancelled", mvgStatus: "failed" }]);
    expect(await reopenSlotEvent(memoryDb, "exp-07")).toBe(false);
    expect(event("exp-07")?.status).toBe("cancelled");
  });
});

describe("blocking a day with people booked", () => {
  it("only touches the days blocked", async () => {
    const unconfirmed = await blockDaysGuard("reboot", new Date("2026-12-31T00:00:00Z"), new Date("2026-12-31T00:00:00Z"), "venue-owner", false);
    expect(unconfirmed?.status).toBe(409);
    expect((unconfirmed?.body as any).affected.map((date: any) => date.day)).toEqual(["2026-12-31"]);

    expect(await blockDaysGuard("reboot", new Date("2026-12-31T00:00:00Z"), new Date("2026-12-31T00:00:00Z"), "venue-owner", true)).toBeNull();
    expect(refunds.calls.map((call) => call.experienceId)).toEqual(["exp-31"]);
    expect(booking("b-24")).toMatchObject({ status: "fully_paid" });
    expect(rows(schema.venueOpenSlotDates).map((row) => [row.day, row.status])).toEqual([["2026-12-31", "cancelled"]]);
  });

  it("goes ahead at once on a day nobody booked", async () => {
    expect(await blockDaysGuard("reboot", new Date("2026-12-25T00:00:00Z"), new Date("2026-12-26T00:00:00Z"), "venue-owner", false)).toBeNull();
  });

  it("asks only about the days a block being changed adds", async () => {
    // A block of the 24th is stretched to the 31st: only the 31st's people are asked about.
    const answer = await blockDaysGuard("reboot", "2026-12-24T00:00:00Z", "2026-12-31T00:00:00Z", "venue-owner", false, {
      alreadyClosed: { startDate: "2026-12-24T00:00:00Z", endDate: "2026-12-24T00:00:00Z" },
    });
    expect(answer?.status).toBe(409);
    expect((answer?.body as any).affected.map((date: any) => date.day)).toEqual(["2026-12-31"]);
    // Its own days stay as they were.
    expect(await blockDaysGuard("reboot", "2026-12-24T00:00:00Z", "2026-12-24T00:00:00Z", "venue-owner", false, {
      alreadyClosed: { startDate: "2026-12-20T00:00:00Z", endDate: "2026-12-26T00:00:00Z" },
    })).toBeNull();
  });

  it("says why when a deal closes the days", async () => {
    const answer = await blockDaysGuard("reboot", "2026-12-31T12:00:00Z", "2026-12-31T12:00:00Z", "venue-owner", false, { message: "The deal closes those days." });
    expect(answer?.body).toMatchObject({ code: "slot_has_bookings", message: "The deal closes those days.", people: 1 });
  });
});

describe("a day closed with nobody there to confirm refunds (the venue's calendar, a deal the organiser accepted)", () => {
  beforeEach(() => {
    memory.tables.set(schema.venues, [{ id: "reboot", createdBy: "venue-owner" }]);
  });

  it("cancels nobody, and tells the venue per booked date with a link to that date, once", async () => {
    const { storage } = await import("../storage");
    vi.mocked(storage.addUserNotice).mockClear();
    const closed = [
      { startDate: new Date("2026-12-24T00:00:00Z"), endDate: new Date("2026-12-24T00:00:00Z") },
      { startDate: new Date("2026-12-31T00:00:00Z"), endDate: new Date("2027-01-02T00:00:00Z") },
    ];
    expect(await tellVenueOfBookedClosedDays("reboot", closed, { key: "calendar", line: "Your own calendar closed this day." })).toBe(2);

    expect(refunds.calls).toEqual([]);
    expect(booking("b-24")).toMatchObject({ status: "fully_paid" });
    expect(booking("b-31")).toMatchObject({ status: "fully_paid" });
    expect(storage.addUserNotice).toHaveBeenCalledTimes(2);
    expect(storage.addUserNotice).toHaveBeenCalledWith({
      userId: "venue-owner",
      noticeKey: "slot-day-closed:calendar:slot-1:2026-12-24",
      kind: "slot_booking",
      title: "Booked on a day you closed: Hyrox class",
      body: "Thu 24 Dec, 18:00: 1 person is booked. Your own calendar closed this day. Their bookings stand and nobody else can book. Cancel the date to refund them if the class can't go ahead.",
      link: "/venue-dashboard?tab=schedule&slot=slot-1&day=2026-12-24",
    });
  });

  it("leaves out the days between the blocks, and a date where only someone who cancelled is left", async () => {
    const { storage } = await import("../storage");
    vi.mocked(storage.addUserNotice).mockClear();
    // Koper Two cancelled the 24th without a refund too: nobody holds a spot there any more.
    Object.assign(booking("b-24"), { status: "cancelled", cancelledAt: new Date(), keepPaymentOnCancel: true });
    const closed = [
      { startDate: new Date("2026-12-24T00:00:00Z"), endDate: new Date("2026-12-24T00:00:00Z") },
      { startDate: new Date("2027-01-07T00:00:00Z"), endDate: new Date("2027-01-07T00:00:00Z") },
    ];
    expect(await tellVenueOfBookedClosedDays("reboot", closed, { key: "deal-exp-9", line: "Your deal closed this day." })).toBe(0);
    expect(storage.addUserNotice).not.toHaveBeenCalled();
  });
});

describe("a date that has started can't be cancelled any more (122.4, 122.7)", () => {
  const series = { startTime: "18:00", endTime: "19:00", slotMinutes: null };
  // Barcelona is UTC+1 in December.
  const at = (clock: string) => new Date(`2026-12-21T${String(Number(clock.slice(0, 2)) - 1).padStart(2, "0")}:${clock.slice(3)}:00Z`);

  it("is open until the class begins, and closed once it has", () => {
    expect(slotDateStarted(series, null, "2026-12-21", [], at("17:59"))).toBe(false);
    expect(slotDateStarted(series, null, "2026-12-21", [], at("18:00"))).toBe(true);
    expect(slotDateStarted(series, null, "2026-12-21", [], at("21:00"))).toBe(true);
    expect(slotDateStarted(series, null, "2026-12-22", [], at("21:00"))).toBe(false);
  });

  it("goes by the date's own time when the venue moved it", () => {
    expect(slotDateStarted(series, { startTime: "19:00", endTime: "20:00" }, "2026-12-21", [], at("18:30"))).toBe(false);
  });

  it("stays open while a later time of the day is still to come", () => {
    const hourly = { startTime: "18:00", endTime: "20:00", slotMinutes: 60 };
    expect(slotDateStarted(hourly, null, "2026-12-21", [], at("18:30"))).toBe(false);
    expect(slotDateStarted(hourly, null, "2026-12-21", [], at("19:00"))).toBe(true);
    // Someone booked on a time the series no longer has, later that day.
    expect(slotDateStarted(series, null, "2026-12-21", ["21:00"], at("19:30"))).toBe(false);
  });
});

describe("the venue's bell line after a date was cancelled", () => {
  it("counts the people booked", () => {
    expect(slotDateCancelledSummary([{ people: 2 }], [])).toBe("2 booked, all refunded in full and told.");
  });
  it("counts people who cancelled without a refund, also when nobody else was booked", () => {
    expect(slotDateCancelledSummary([], [{ people: 1 }])).toBe("1 who cancelled earlier without a refund is refunded too.");
    expect(slotDateCancelledSummary([{ people: 2 }], [{ people: 1 }, { people: 2 }]))
      .toBe("2 booked, all refunded in full and told. 3 who cancelled earlier without a refund are refunded too.");
  });
  it("says nobody had booked it when nobody had", () => {
    expect(slotDateCancelledSummary([], [])).toBe("Nobody had booked it.");
  });
});
