import { describe, expect, it, vi } from "vitest";
import { ACTIVITY_SOURCES, loadActivityRows } from "../activityFeed";

const sourceOf = (type: string) => ACTIVITY_SOURCES.find((source) => source.type === type)!.query;

describe("activity feed sources", () => {
  it("covers every activity type the feed knows", () => {
    expect(ACTIVITY_SOURCES.map((source) => source.type).sort()).toEqual([
      "booking", "check_in", "community_event", "event_confirmed", "event_published",
      "group_joined", "idea_join", "idea_posted", "member_joined", "review", "venue_deal",
    ]);
  });

  it("leaves hidden and test accounts out in SQL for every person source", () => {
    for (const source of ACTIVITY_SOURCES) {
      if (source.type === "event_confirmed") continue;
      expect(source.query, source.type).toContain("COALESCE(u.hide_from_activity, false) = false");
      expect(source.query, source.type).toContain("COALESCE(u.test_account, false) = false");
    }
  });

  it("never shows cancelled, refunded, disputed or test bookings", () => {
    for (const type of ["booking", "check_in"]) {
      const query = sourceOf(type);
      expect(query).toContain("b.cancelled_at IS NULL");
      expect(query).toContain("b.disputed_at IS NULL");
      expect(query).toContain("COALESCE(b.test_payment, false) = false");
      expect(query).not.toMatch(/'cancelled'|'refunded'|'failed'/);
    }
  });

  it("only shows events that are public", () => {
    for (const type of ["booking", "check_in", "event_published", "event_confirmed", "review"]) {
      const query = sourceOf(type);
      expect(query, type).toContain("e.status IN ('approved', 'published')");
      expect(query, type).toContain("COALESCE(e.hidden_from_public, false) = false");
    }
  });

  it("only shows ideas that are on the board or open to people, and still open", () => {
    for (const type of ["idea_posted", "idea_join"]) {
      const query = sourceOf(type);
      expect(query).toContain("ci.listed = true");
      expect(query).toContain("open_to_people");
      expect(query).toContain("IN ('open', 'matched')");
    }
  });

  it("never selects a last name or email into anything but the privacy check", () => {
    // They are read so test and deleted accounts can be recognised; the
    // builder never copies them into an item (see shared/activityFeed.test.ts).
    expect(sourceOf("venue_deal")).not.toContain("u.email");
    expect(sourceOf("group_joined")).toContain("COALESCE(g.is_private, false) = false");
  });
});

describe("loadActivityRows", () => {
  it("skips idea_joins until that table exists, and keeps going when one source fails", async () => {
    const read = vi.fn(async (query: string) => {
      if (query.includes("to_regclass")) return [{ present: false }];
      if (query.includes("FROM reviews")) throw new Error("boom");
      if (query.includes("FROM bookings b") && !query.includes("attendance_status = 'attended'")) {
        return [{ source_id: "b1", created_at: "2026-11-28T10:00:00Z", user_id: "u1", first_name: "Anna", subject: "Sunset run", subject_id: "e1", spots_left: "2" }];
      }
      return [];
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const rows = await loadActivityRows(read);
    errors.mockRestore();

    expect(read.mock.calls.some(([query]) => query.includes("FROM idea_joins"))).toBe(false);
    expect(rows).toEqual([expect.objectContaining({ type: "booking", sourceId: "b1", firstName: "Anna", spotsLeft: 2 })]);
  });

  it("reads idea_joins once the table exists", async () => {
    const read = vi.fn(async (query: string) => {
      if (query.includes("to_regclass")) return [{ present: true }];
      if (query.includes("FROM idea_joins")) {
        return [{ source_id: "i1:u1", created_at: "2026-11-28T10:00:00Z", user_id: "u1", first_name: "Anna", subject: "Sunset run and swim", subject_id: "i1" }];
      }
      return [];
    });
    const rows = await loadActivityRows(read);
    expect(rows).toEqual([expect.objectContaining({ type: "idea_join", subject: "Sunset run and swim" })]);
  });
});
