import { beforeEach, describe, expect, it, vi } from "vitest";

// Tim, 10 Dec: "Delete venue" rejected the venue instead (approved off,
// status rejected, one more rejection), so a deleted venue came back as a
// rejected one and could not be removed. And slots can only be opened on an
// approved venue, as Events only lists those.

const state = vi.hoisted(() => ({
  counts: {} as Record<string, number>,
  deleteError: null as any,
  deleted: [] as string[],
  updates: [] as any[],
}));

vi.mock("../db", () => ({
  db: {
    execute: async (query: any) => {
      const text = JSON.stringify(query);
      const table = Object.keys(state.counts).find((name) => text.includes(`\\"${name}\\"`));
      return { rows: [{ count: table ? state.counts[table] : 0 }] };
    },
    delete: () => ({
      where: async () => {
        if (state.deleteError) throw state.deleteError;
        state.deleted.push("venue");
      },
    }),
    update: () => ({
      set: (values: any) => ({
        where: async () => {
          state.updates.push(values);
        },
      }),
    }),
  },
}));

import { removeVenue, venueRemovalMessage } from "../venueRemoval";
import { slotVenueRefusal, VENUE_NOT_APPROVED_MESSAGE, VENUE_REMOVED_MESSAGE, VENUE_WAITING_MESSAGE } from "../venueSlotGate";

beforeEach(() => {
  state.counts = {};
  state.deleteError = null;
  state.deleted = [];
  state.updates = [];
});

describe("removeVenue", () => {
  it("deletes a venue nothing points at", async () => {
    const removal = await removeVenue("v1");
    expect(removal).toEqual({ outcome: "deleted", references: {} });
    expect(state.deleted).toEqual(["venue"]);
    expect(state.updates).toEqual([]);
    expect(venueRemovalMessage(removal)).toBe("Venue deleted.");
  });

  it("archives a venue that slots and events point at, never as a rejection", async () => {
    state.counts = { venue_open_slots: 1, experiences: 2 };
    const removal = await removeVenue("v1");
    expect(removal).toEqual({ outcome: "archived", references: { events: 2, slots: 1 } });
    expect(state.deleted).toEqual([]);
    expect(state.updates).toHaveLength(1);
    expect(state.updates[0]).toMatchObject({ status: "archived", approved: false });
    expect(state.updates[0].archivedAt).toBeInstanceOf(Date);
    expect(state.updates[0]).not.toHaveProperty("rejectionCount");
    expect(venueRemovalMessage(removal)).toContain("events, slots still point at it");
  });

  it("archives when a record it does not know about blocks the delete", async () => {
    state.deleteError = Object.assign(new Error("fk"), { code: "23503" });
    const removal = await removeVenue("v1");
    expect(removal.outcome).toBe("archived");
    expect(state.updates[0]).toMatchObject({ status: "archived" });
  });
});

describe("slotVenueRefusal", () => {
  it("lets an approved venue open slots and says why the others can't", () => {
    expect(slotVenueRefusal({ approved: true, status: "approved" })).toBeNull();
    expect(slotVenueRefusal({ approved: false, status: "pending" })).toBe(VENUE_WAITING_MESSAGE);
    expect(slotVenueRefusal({ approved: false, status: "draft" })).toBe(VENUE_WAITING_MESSAGE);
    expect(slotVenueRefusal({ approved: false, status: "rejected" })).toBe(VENUE_NOT_APPROVED_MESSAGE);
    expect(slotVenueRefusal({ approved: false, status: "archived", archivedAt: new Date() })).toBe(VENUE_REMOVED_MESSAGE);
    expect(VENUE_WAITING_MESSAGE).toBe("Your venue is waiting for approval. You can open slots once it is approved.");
  });
});
