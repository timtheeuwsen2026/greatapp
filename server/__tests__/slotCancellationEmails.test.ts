import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The date and time a slot booking's cancellation emails say (122.4). A date
 * the venue moved with "Edit this date" (122.2) ends when it now ends: the
 * hidden event keeps the time in step, the series does not know it.
 */

const state = vi.hoisted(() => ({ row: null as any, rendered: null as any }));

vi.mock("../db", () => {
  const chain: any = {};
  for (const step of ["select", "from", "innerJoin", "leftJoin", "where"]) chain[step] = () => chain;
  chain.limit = async () => (state.row ? [state.row] : []);
  return { db: chain };
});
vi.mock("../notifications", () => ({
  renderBaseEmail: (opts: any) => { state.rendered = opts; return {}; },
  sendEmailOnce: async () => ({ success: true }),
}));
vi.mock("../publicUrl", () => ({ getConfiguredPublicAppBaseUrl: () => "https://great.test" }));
vi.mock("../storage", () => ({ storage: { getUser: async () => ({ email: "rosa@reboot.test", firstName: "Rosa" }) } }));

const { slotWhenForExperience, venueKeptLabel, sendSlotDateCancelledVenueEmail } = await import("../slotCancellationEmails");

const SLOT = { id: "slot-1", title: "Hyrox class", startTime: "18:00", endTime: "19:00", slotMinutes: null };
const VENUE = { id: "reboot", name: "Reboot Bruc", createdBy: "venue-owner", contactEmail: null };

beforeEach(() => {
  state.row = null;
});

describe("when a slot booking is, in its cancellation emails", () => {
  it("is the series' time on an ordinary date", async () => {
    state.row = { link: { day: "2026-12-30", startTime: "18:00" }, slot: SLOT, venue: VENUE, eventEnd: "19:00" };
    expect((await slotWhenForExperience("exp-30"))?.when).toBe("Wed 30 Dec, 18:00 to 19:00");
  });

  it("is the date's own time when the venue moved it", async () => {
    // Moved to 19:00–20:00: the link and the hidden event say so, the series still says 18:00–19:00.
    state.row = { link: { day: "2026-12-30", startTime: "19:00" }, slot: SLOT, venue: VENUE, eventEnd: "20:00" };
    const when = await slotWhenForExperience("exp-30");
    expect(when).toMatchObject({ startTime: "19:00", endTime: "20:00", when: "Wed 30 Dec, 19:00 to 20:00" });
  });

  it("is null for an event that is not a slot time", async () => {
    expect(await slotWhenForExperience("event-1")).toBeNull();
  });
});

describe("what the venue is told it is still paid for a booking cancelled without a refund", () => {
  it("is the great price less Great's fee, as the payout pays it", () => {
    // Tim's test: €20 paid, €4 fee, the venue keeps €16 (not the €20 the participant paid).
    expect(venueKeptLabel({ status: "cancelled", amount: "20.00", totalPrice: "20.00", platformFeeAmount: "4.00", ticketQuantity: 1 }, "eur")).toBe("€16.00");
    // Three spots, 20% fee.
    expect(venueKeptLabel({ status: "cancelled", amount: "60.00", totalPrice: "60.00", platformFeeAmount: "12.00", ticketQuantity: 3 }, "eur")).toBe("€48.00");
  });

  it("is nothing for a test booking, which is never paid out", () => {
    expect(venueKeptLabel({ status: "cancelled", amount: "20.00", platformFeeAmount: "4.00", testPayment: true }, "eur")).toBeNull();
  });
});

describe("the venue's email after it cancelled a date", () => {
  const base = { to: "rosa@reboot.test", firstName: "Rosa", title: "Hyrox class", when: "2027-01-05, 18:00", failed: 0, why: "venue" as const, key: "slot-1:2027-01-05" };

  it("counts people who cancelled without a refund among the refunded", async () => {
    await sendSlotDateCancelledVenueEmail({ ...base, people: [{ name: "Koper Two", people: 2, outcome: "refunded" }], kept: [{ name: "Koper One", people: 1 }] });
    expect(state.rendered.bodyText).toContain("Everyone booked (2 people) is refunded in full and has been told: Koper Two. 1 person who cancelled earlier without a refund gets their money back too: Koper One.");
    expect(state.rendered.receiptRows).toContainEqual({ label: "Refunded", value: "3 people" });
  });

  it("does not say nobody had booked when the only booking was cancelled without a refund", async () => {
    await sendSlotDateCancelledVenueEmail({ ...base, people: [], kept: [{ name: "Koper One", people: 1 }] });
    expect(state.rendered.bodyText).not.toContain("Nobody had booked it");
    expect(state.rendered.bodyText).toContain("Nobody was booked any more. 1 person who cancelled earlier without a refund gets their money back too: Koper One.");
    expect(state.rendered.receiptRows).toContainEqual({ label: "Refunded", value: "1 person" });
  });

  it("says nobody had booked a date nobody booked", async () => {
    await sendSlotDateCancelledVenueEmail({ ...base, people: [] });
    expect(state.rendered.bodyText).toContain("Nobody had booked it.");
    expect(state.rendered.receiptRows).toContainEqual({ label: "Refunded", value: "0 people" });
  });
});
