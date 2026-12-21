import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The date and time a slot booking's cancellation emails say (122.4). A date
 * the venue moved with "Edit this date" (122.2) ends when it now ends: the
 * hidden event keeps the time in step, the series does not know it.
 */

const state = vi.hoisted(() => ({ row: null as any }));

vi.mock("../db", () => {
  const chain: any = {};
  for (const step of ["select", "from", "innerJoin", "leftJoin", "where"]) chain[step] = () => chain;
  chain.limit = async () => (state.row ? [state.row] : []);
  return { db: chain };
});
vi.mock("../notifications", () => ({ renderBaseEmail: () => ({}), sendEmailOnce: async () => ({ success: true }) }));
vi.mock("../publicUrl", () => ({ getConfiguredPublicAppBaseUrl: () => "https://great.test" }));
vi.mock("../storage", () => ({ storage: { getUser: async () => ({ email: "rosa@reboot.test", firstName: "Rosa" }) } }));

const { slotWhenForExperience } = await import("../slotCancellationEmails");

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
