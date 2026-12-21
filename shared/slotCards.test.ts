import { describe, expect, it, vi } from "vitest";
import {
  NON_REFUNDABLE_LINE,
  formatSeriesDays,
  houseRulesTeaser,
  mixDeck,
  slotCutoffLine,
  slotHouseRules,
  slotPriceView,
  slotRefundLine,
  slotSeries,
  slotTimeStartsAt,
} from "./slotCards";
import type { OpenSlot } from "./venueOpenSlots";

// Tim, points 121 and 122: one card per venue slot series with its days, at
// most one card per venue per round, card types mixed; the great price with
// the walk-in price crossed out; a line on the house rules; the refund policy
// and the cut-off on the detail.

const slot = (overrides: Partial<OpenSlot> & Record<string, unknown> = {}): OpenSlot & Record<string, unknown> => ({
  id: "hiit",
  venueId: "reboot",
  title: "Morning HIIT",
  weekdays: ["thu"],
  startTime: "18:00",
  endTime: "19:00",
  spots: 9,
  pricePerPerson: "20.00",
  currency: "EUR",
  openTo: ["bookings"],
  startsOn: "2027-01-07", // a Thursday
  repeatWeeks: 12,
  status: "published",
  ticketType: "paid",
  priceUnit: "person",
  ...overrides,
});

describe("one card per slot series (point 121)", () => {
  it("gathers a weekly slot's coming dates on one entry, soonest series first", () => {
    const yoga = slot({ id: "yoga", venueId: "yoga-one", weekdays: ["tue"], startsOn: "2027-01-05", startTime: "09:00" });
    const series = slotSeries([slot(), yoga, slot({ id: "draft", status: "draft" })], "2027-01-06", { days: 3 });
    expect(series.map((entry) => entry.slot.id)).toEqual(["hiit", "yoga"]);
    expect(series[0]).toMatchObject({ key: "hiit|2027-01-07", day: "2027-01-07", days: ["2027-01-07", "2027-01-14", "2027-01-21"] });
    expect(series[1].days).toEqual(["2027-01-12", "2027-01-19", "2027-01-26"]);
  });

  it("keeps only the dates a filter lets through, and drops a series with none", () => {
    const series = slotSeries([slot()], "2027-01-06", { days: 4, keep: (_slot, day) => day !== "2027-01-07" });
    expect(series[0]).toMatchObject({ day: "2027-01-14", days: ["2027-01-14", "2027-01-21", "2027-01-28"] });
    expect(slotSeries([slot()], "2027-01-06", { keep: () => false })).toEqual([]);
  });

  it("leaves out today's date once the slot is over", () => {
    expect(slotSeries([slot()], "2027-01-07", { days: 2, nowTime: "19:30" })[0].days).toEqual(["2027-01-14", "2027-01-21"]);
  });

  it("names the dates with the month once per month", () => {
    expect(formatSeriesDays(["2027-01-07", "2027-01-14", "2027-01-21"])).toBe("Thu 7, Thu 14, Thu 21 Jan");
    expect(formatSeriesDays(["2026-12-30", "2027-01-06", "2027-01-13"])).toBe("Wed 30 Dec, Wed 6, Wed 13 Jan");
    expect(formatSeriesDays(["2027-01-07"])).toBe("Thu 7 Jan");
  });

  it("says the own time of a date the venue moved, since the card shows the first date's time (122.2)", () => {
    const moved = slot({ dateExceptions: [{ day: "2027-01-14", status: "changed", startTime: "17:00", endTime: "18:00" }] });
    const [series] = slotSeries([moved], "2027-01-06", { days: 3 });
    expect(series.days).toEqual(["2027-01-07", "2027-01-14", "2027-01-21"]);
    expect(series.times).toEqual(["18:00 to 19:00", "17:00 to 18:00", "18:00 to 19:00"]);
    expect(formatSeriesDays(series.days, series.times)).toBe("Thu 7 Jan, Thu 14 Jan (17:00 to 18:00), Thu 21 Jan");
    // All at the same time: as before.
    expect(formatSeriesDays(["2026-12-30", "2027-01-06", "2027-01-13"], ["18:00 to 19:00", "18:00 to 19:00", "18:00 to 19:00"]))
      .toBe("Wed 30 Dec, Wed 6, Wed 13 Jan");
  });
});

describe("the order of the stack (point 121)", () => {
  type Card = { id: string; kind: string; at: number; venue?: string | null };
  const ids = (cards: Card[]) => mixDeck(cards).map((card) => card.id);

  it("shows at most one card per venue per round", () => {
    const cards: Card[] = [
      { id: "reboot-hiit", kind: "slot", at: 1, venue: "reboot" },
      { id: "reboot-yoga", kind: "slot", at: 2, venue: "reboot" },
      { id: "e1", kind: "event", at: 3 },
      { id: "ignite", kind: "slot", at: 4, venue: "ignite" },
      { id: "e2", kind: "event", at: 5 },
    ];
    const order = ids(cards);
    // Reboot's second series waits until every other card of the first round.
    expect(order[order.length - 1]).toBe("reboot-yoga");
    expect(order.indexOf("ignite")).toBeLessThan(order.indexOf("reboot-yoga"));
  });

  it("mixes the kinds so slot cards do not come in a row", () => {
    const cards: Card[] = [
      { id: "s1", kind: "slot", at: 1, venue: "a" },
      { id: "s2", kind: "slot", at: 2, venue: "b" },
      { id: "s3", kind: "slot", at: 3, venue: "c" },
      { id: "e1", kind: "event", at: 4 },
      { id: "i1", kind: "idea", at: 5 },
      { id: "e2", kind: "event", at: 6 },
    ];
    const order = mixDeck(cards);
    expect(order.map((card) => card.id)).toEqual(["s1", "e1", "s2", "i1", "s3", "e2"]);
    for (let i = 1; i < order.length; i += 1) expect(order[i].kind).not.toBe(order[i - 1].kind);
  });

  it("keeps time order within a kind, and two of a kind only when nothing else is left", () => {
    const cards: Card[] = [
      { id: "e2", kind: "event", at: 2 },
      { id: "e1", kind: "event", at: 1 },
      { id: "s1", kind: "slot", at: 3, venue: "a" },
      { id: "e3", kind: "event", at: 4 },
    ];
    expect(ids(cards)).toEqual(["e1", "s1", "e2", "e3"]);
  });
});

describe("the price on cards, rows and the detail (122.1)", () => {
  it("shows the great price with the walk-in price crossed out and the discount", () => {
    expect(slotPriceView(slot({ walkInPrice: "25.00" }))).toEqual({ type: "paid", label: "€20 per person", walkIn: "€25", discountPct: 20 });
  });

  it("crosses nothing out without a walk-in price, or when it is not higher", () => {
    expect(slotPriceView(slot())).toMatchObject({ label: "€20 per person", walkIn: null, discountPct: null });
    expect(slotPriceView(slot({ walkInPrice: "20" })).walkIn).toBeNull();
    expect(slotPriceView(slot({ walkInPrice: "" })).walkIn).toBeNull();
  });

  it("says Pay what you want and Free, never an amount for them", () => {
    expect(slotPriceView(slot({ ticketType: "pwyw", walkInPrice: 25 }))).toMatchObject({ label: "Pay what you want", walkIn: null });
    expect(slotPriceView(slot({ ticketType: "free", pricePerPerson: null, walkInPrice: 25 }))).toMatchObject({ label: "Free", walkIn: null });
  });

  it("an hourly price says per hour", () => {
    expect(slotPriceView(slot({ priceUnit: "hour", pricePerPerson: "12.50", walkInPrice: "15" }))).toMatchObject({ label: "€12.50 per hour", walkIn: "€15", discountPct: 17 });
  });
});

describe("house rules on the card (122.5)", () => {
  it("is the first sentence, with … when more follows", () => {
    expect(houseRulesTeaser("Arrive 10 minutes early. Late arrivals cannot join the class.")).toBe("Arrive 10 minutes early…");
    expect(houseRulesTeaser("Arrive on time.")).toBe("Arrive on time.");
    expect(houseRulesTeaser("- Bring a towel\n- No shoes on the mats")).toBe("Bring a towel…");
  });

  it("cuts a long sentence at a word", () => {
    const teaser = houseRulesTeaser("Please arrive at least ten minutes before the class starts so the coach can explain the warm-up to everybody.");
    expect(teaser).toBe("Please arrive at least ten minutes before the class starts…");
    expect(teaser!.length).toBeLessThanOrEqual(61);
  });

  it("is nothing without rules, and the venue's rules stand in for a slot without its own", () => {
    expect(houseRulesTeaser("   ")).toBeNull();
    expect(houseRulesTeaser(null)).toBeNull();
    expect(slotHouseRules({ houseRules: " ", venueHouseRules: "No street shoes." })).toBe("No street shoes.");
    expect(slotHouseRules({ houseRules: "Arrive on time.", venueHouseRules: "No street shoes." })).toBe("Arrive on time.");
    expect(slotHouseRules({})).toBeNull();
  });
});

describe("refund policy and cut-off on the detail (122.3, 122.4)", () => {
  it("non-refundable is the default", () => {
    expect(slotRefundLine({})).toBe(NON_REFUNDABLE_LINE);
    expect(slotRefundLine({ refundPolicy: "non_refundable" })).toBe("Non-refundable: no refund if you cancel or don't show up.");
  });

  it("flexible says until when, in the venue's city", () => {
    const start = slotTimeStartsAt({ venueCity: "Barcelona" }, "2027-01-07", "18:00");
    const after = "After that, no refund, also if you don't show up.";
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-12-21T12:00:00Z"));
      expect(slotRefundLine({ refundPolicy: "flexible", refundHours: 24, venueCity: "Barcelona" }, start)).toBe(`Flexible: free cancellation until Wed 6 Jan, 18:00. ${after}`);
      // Read after that moment: no free cancellation is offered any more.
      vi.setSystemTime(new Date("2027-01-06T18:00:00Z"));
      expect(slotRefundLine({ refundPolicy: "flexible", refundHours: 24, venueCity: "Barcelona" }, start))
        .toBe("Free cancellation ended Wed 6 Jan, 18:00: no refund any more if you cancel or don't show up.");
    } finally {
      vi.useRealTimers();
    }
    expect(slotRefundLine({ refundPolicy: "flexible", refundHours: 2 })).toBe(`Flexible: free cancellation until 2 hours before the start. ${after}`);
    expect(slotRefundLine({ refundPolicy: "flexible", refundHours: null })).toBe(`Flexible: free cancellation until the start. ${after}`);
  });

  it("says the cut-off only when there is one", () => {
    expect(slotCutoffLine({ bookingCutoffHours: 3 })).toBe("Bookings close 3 hours before the start.");
    expect(slotCutoffLine({ bookingCutoffHours: 1 })).toBe("Bookings close 1 hour before the start.");
    expect(slotCutoffLine({ bookingCutoffHours: null })).toBeNull();
    expect(slotCutoffLine({})).toBeNull();
  });
});
