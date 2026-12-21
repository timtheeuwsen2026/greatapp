import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * "Set up your payouts" goes out at a paid booking to whoever is owed money
 * and has no Stripe account. Each booked date and time of a venue's slot is
 * its own hidden event, so a key per event mailed the venue once per date
 * (ten mails in 13 minutes). For slots it is once per venue, then not again
 * for 7 days; an event still gets its own.
 */

const state = vi.hoisted(() => ({
  ledger: [] as Array<{ eventKey: string; createdAt: Date }>,
  sent: [] as Array<{ eventKey: string; eventName: string; to: string }>,
}));

vi.mock("drizzle-orm", async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    and: (...preds: any[]) => ({ op: "and", preds }),
    like: (_col: any, pattern: string) => ({ op: "like", pattern }),
    gte: (_col: any, value: Date) => ({ op: "gte", value }),
  };
});

vi.mock("../db", async () => {
  const schema = await import("@shared/schema");
  const matches = (pred: any, row: { eventKey: string; createdAt: Date }): boolean => {
    if (pred.op === "and") return pred.preds.every((p: any) => matches(p, row));
    if (pred.op === "like") return row.eventKey.startsWith(pred.pattern.replace(/%$/, ""));
    if (pred.op === "gte") return row.createdAt >= pred.value;
    return true;
  };
  return {
    db: {
      select: () => ({
        from: (table: any) => ({
          limit: async () => [],
          where: (pred: any) => ({
            limit: async () => (table === schema.emailNotificationEvents ? state.ledger.filter((row) => matches(pred, row)) : []),
          }),
        }),
      }),
    },
  };
});

const EVENTS: Record<string, any> = {
  "slot-23": { id: "slot-23", slug: "slot-2026-12-23-1800-aa11bb22", title: "QA Yoga Wednesday", venue: "Raro Coffee", linkedVenueId: "raro" },
  "slot-30": { id: "slot-30", slug: "slot-2026-12-30-1800-cc33dd44", title: "QA Yoga Wednesday", venue: "Raro Coffee", linkedVenueId: "raro" },
  "run": { id: "run", slug: "sunday-run", title: "Sunday run", venue: "Raro Coffee", linkedVenueId: "raro" },
};
vi.mock("../storage", () => ({
  storage: {
    getExperience: async (id: string) => EVENTS[id],
    getSplitRecipientsByExperience: async () => [
      { recipientType: "venue", userId: "rosa", stripeAccountId: null, isActive: true, splitValue: "85" },
    ],
    getPromoterProfile: async () => undefined,
    getUser: async () => ({ id: "rosa", email: "rosa@raro.test", firstName: "Rosa" }),
  },
}));
vi.mock("../payout-scheduler", () => ({ buildDefaultRecipients: async () => [] }));
vi.mock("../notifications", () => ({
  notificationService: {
    // The ledger's unique key: a key already sent is not sent again.
    sendPayoutSetupReminderEmail: vi.fn(async (opts: any) => {
      if (state.ledger.some((row) => row.eventKey === opts.eventKey)) return;
      state.ledger.push({ eventKey: opts.eventKey, createdAt: new Date() });
      state.sent.push({ eventKey: opts.eventKey, eventName: opts.eventName, to: opts.to });
    }),
  },
}));

const { remindPayoutAccountSetup } = await import("../payoutSetupReminders");

beforeEach(() => {
  state.ledger = [];
  state.sent = [];
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-21T22:22:00Z"));
});

describe("asking a venue to set up payouts for its slots", () => {
  it("mails once for all of its slots' dates, not once per date", async () => {
    await remindPayoutAccountSetup("slot-23", {});
    await remindPayoutAccountSetup("slot-30", {});
    vi.setSystemTime(new Date("2026-12-21T22:35:00Z"));
    await remindPayoutAccountSetup("slot-23", {});
    expect(state.sent).toEqual([
      { eventKey: "payout_setup:slots:raro:rosa:venue:2026-12-21", eventName: "your slots at Raro Coffee", to: "rosa@raro.test" },
    ]);
    vi.useRealTimers();
  });

  it("asks again after 7 days while nobody connected Stripe", async () => {
    await remindPayoutAccountSetup("slot-23", {});
    vi.setSystemTime(new Date("2026-12-28T22:00:00Z"));
    await remindPayoutAccountSetup("slot-30", {});
    expect(state.sent).toHaveLength(1);
    vi.setSystemTime(new Date("2026-12-28T22:23:00Z"));
    await remindPayoutAccountSetup("slot-30", {});
    expect(state.sent.map((mail) => mail.eventKey)).toEqual([
      "payout_setup:slots:raro:rosa:venue:2026-12-21",
      "payout_setup:slots:raro:rosa:venue:2026-12-28",
    ]);
    vi.useRealTimers();
  });

  it("still mails once per event for an organiser's event", async () => {
    await remindPayoutAccountSetup("slot-23", {});
    await remindPayoutAccountSetup("run", {});
    expect(state.sent.map((mail) => [mail.eventKey, mail.eventName])).toEqual([
      ["payout_setup:slots:raro:rosa:venue:2026-12-21", "your slots at Raro Coffee"],
      ["payout_setup:run:rosa:venue", "Sunday run"],
    ]);
    vi.useRealTimers();
  });
});
