import { describe, expect, it, vi } from "vitest";

/**
 * A day the venue's own calendar closes (iCal import) may have people booked
 * on one of its slots (122.4). The sync runs without a person, so nobody is
 * refunded: the venue is told which booked times clash, for the days the
 * sync just closed.
 */

const tell = vi.hoisted(() => vi.fn(async () => 1));
vi.mock("../slotDateCancellation", () => ({ tellVenueOfBookedClosedDays: tell }));

vi.mock("../ical", async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    fetchIcalFeed: async () => [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "DTSTART;VALUE=DATE:20261231",
      "DTEND;VALUE=DATE:20270101",
      "UID:new-year@airbnb.com",
      "SUMMARY:Reserved",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n"),
  };
});

vi.mock("../db", async () => {
  const schema = await import("../../shared/schema");
  // Each query answers by the table it reads; writes answer nothing.
  const chain = (rows: () => any[]): any => new Proxy({}, {
    get: (_target, key) => key === "then"
      ? (resolve: any, reject: any) => Promise.resolve().then(rows).then(resolve, reject)
      : () => chain(rows),
  });
  return {
    db: {
      select: (fields?: Record<string, unknown>) => ({
        from: (table: any) => chain(() => {
          if (table === schema.venues) return [{ id: "raro", urls: ["https://calendar.test/raro.ics"] }];
          return fields && "count" in fields ? [{ count: 1 }] : [];
        }),
      }),
      insert: () => chain(() => []),
      update: () => chain(() => []),
      delete: () => chain(() => []),
    },
  };
});

const { syncVenueIcalFeeds } = await import("../icalSync");

describe("a sync of the venue's own calendar", () => {
  it("tells the venue about people booked on the days it closed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-21T10:00:00Z"));
    try {
      const result = await syncVenueIcalFeeds("raro");
      expect(result.feeds[0]).toMatchObject({ ok: true, added: 1 });
    } finally {
      vi.useRealTimers();
    }
    expect(tell).toHaveBeenCalledWith(
      "raro",
      [expect.objectContaining({ startDate: new Date("2026-12-31T00:00:00Z"), endDate: new Date("2026-12-31T00:00:00Z") })],
      { key: "calendar", line: "Your own calendar closed this day." },
    );
  });
});
