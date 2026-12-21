import { eventTimeZone } from "./eventTime";
import { NON_REFUNDABLE_TEXT, slotPolicySnapshot, slotPolicyText } from "./slotRefundPolicy";
import {
  formatSlotDay,
  formatSlotPrice,
  formatSlotTime,
  formatSlotPriceWithUnit,
  liveSlotOccurrences,
  SLOT_SOLD_OUT,
  slotStartsAt,
  slotTicketType,
  type OpenSlot,
  type SlotTicketType,
} from "./venueOpenSlots";

/**
 * What participants see of a venue's paid slot (Tim, points 121 and 122): one
 * card per slot series with its next dates, the great price with the walk-in
 * price crossed out, a line on the house rules, and on the detail the refund
 * policy and the booking cut-off.
 *
 * Pure: the Swipe stack, the Events list, the slot detail and the venue page
 * all read these.
 */

/** The point 122 fields a slot may carry (venue_open_slots), and its venue's own house rules. */
export type SlotExtras = {
  /** The walk-in price, shown crossed out next to the great price. */
  walkInPrice?: number | string | null;
  /** non_refundable | flexible. */
  refundPolicy?: string | null;
  /** Flexible: free cancellation until this many hours before the start. */
  refundHours?: number | null;
  /** The slot's own house rules. Empty: the venue's. */
  houseRules?: string | null;
  /** No bookings in the last N hours before the start. */
  bookingCutoffHours?: number | null;
  repeatForever?: boolean | null;
  /** The venue's house rules (venues.house_rules), sent with the public list. */
  venueHouseRules?: string | null;
  venueCity?: string | null;
};

// ── One card per series (point 121) ─────────────────────────────────────────

/** How many coming dates a series card names. */
export const SERIES_DAYS_ON_CARD = 3;

/**
 * A slot series as one card or row: its next dates, soonest first. `day` is
 * the first, and `slot` is the slot as it is on that day. `times` has each
 * date's own "18:00 to 19:00", in the order of `days`: a date the venue
 * changed (point 122.2) can differ from the first.
 */
export type SlotSeries<S extends OpenSlot = OpenSlot> = { key: string; slot: S; day: string; days: string[]; times: string[] };

/**
 * The coming dates of each live slot, one entry per slot, soonest first.
 * Every date of a slot comes from here, so when a slot learns about cancelled
 * or changed dates (point 122.2) only this needs to follow.
 *
 * `days`: how many dates per slot at most. `keep`: leaves dates out (a
 * filter); a slot with no date left is left out.
 */
export function slotSeries<S extends OpenSlot>(
  slots: S[],
  today: string,
  options: { days?: number; nowTime?: string | null; keep?: (slot: S, day: string) => boolean } = {},
): SlotSeries<S>[] {
  const per = Math.max(1, Math.floor(options.days ?? 6));
  const bySlot = new Map<string, SlotSeries<S>>();
  for (const entry of liveSlotOccurrences(slots, today, { perSlot: per, nowTime: options.nowTime ?? null })) {
    if (options.keep && !options.keep(entry.slot, entry.day)) continue;
    const found = bySlot.get(entry.slot.id);
    const time = formatSlotTime(entry.slot);
    if (found) {
      found.days.push(entry.day);
      found.times.push(time);
    } else bySlot.set(entry.slot.id, { key: entry.key, slot: entry.slot, day: entry.day, days: [entry.day], times: [time] });
  }
  return Array.from(bySlot.values()).sort((a, b) =>
    a.day === b.day ? a.slot.startTime.localeCompare(b.slot.startTime) : a.day.localeCompare(b.day));
}

/**
 * "Thu 8, Thu 15, Thu 22 Jan"; across months "Wed 30 Dec, Wed 6, Wed 13 Jan".
 * The month is said once per run of dates in the same month.
 *
 * With `times` (each date's own time, as SlotSeries has them), a date whose
 * time differs from the first date's says its own, because the card or row
 * shows the first date's time for all of them (point 122.2):
 * "Wed 23 Dec, Wed 6 Jan (17:00 to 18:00), Wed 13 Jan".
 */
export function formatSeriesDays(days: string[], times?: string[] | null): string {
  const parts = days
    .map((day, index) => ({ words: formatSlotDay(day).split(" "), time: times?.[index] ?? null }))
    .filter((part) => part.words.length === 3);
  const first = parts[0]?.time ?? null;
  const own = (part: (typeof parts)[number]) => !!part.time && !!first && part.time !== first;
  return parts
    .map((part, index) => {
      const [weekday, date, month] = part.words;
      if (own(part)) return `${weekday} ${date} ${month} (${part.time})`;
      const next = parts[index + 1];
      return next && next.words[2] === month && !own(next) ? `${weekday} ${date}` : `${weekday} ${date} ${month}`;
    })
    .join(", ");
}

/** A card in the stack, as far as mixing goes: its kind, when it is, and its venue for slot cards. */
export type MixEntry = { kind: string; at: number; venue?: string | null };

/**
 * The order of the Swipe stack (point 121): soonest first, at most one card
 * per venue per round, and the card types mixed.
 *
 * - Round: a venue's first series is in the first round, its second series in
 *   the second, and so on. A round ends before the next starts, so a venue
 *   never shows twice before every other card of the round was seen.
 * - Mixed: within a round, the next card is the soonest one of another kind
 *   than the card before it; only when none is left do two of a kind follow.
 */
export function mixDeck<T extends MixEntry>(items: T[]): T[] {
  const sorted = items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => a.item.at - b.item.at || a.index - b.index)
    .map(({ item }) => item);
  const perVenue = new Map<string, number>();
  const rounds: T[][] = [];
  for (const item of sorted) {
    let round = 0;
    if (item.venue) {
      round = perVenue.get(item.venue) ?? 0;
      perVenue.set(item.venue, round + 1);
    }
    (rounds[round] ??= []).push(item);
  }
  const out: T[] = [];
  let last: string | null = null;
  for (const round of rounds) {
    const left = (round ?? []).slice();
    while (left.length) {
      const other = left.findIndex((item) => item.kind !== last);
      const [next] = left.splice(other < 0 ? 0 : other, 1);
      out.push(next);
      last = next.kind;
    }
  }
  return out;
}

// ── The price (122.1) ───────────────────────────────────────────────────────

export type SlotPriceView = {
  type: SlotTicketType;
  /** "€20 per person", "€10 per hour", "Pay what you want", "Free", or the venue's words. */
  label: string;
  /** "€25": the walk-in price to cross out. Only when it is above the great price. */
  walkIn: string | null;
  /** 20 for 20% off the walk-in price. */
  discountPct: number | null;
};

const toNumber = (value: unknown): number | null => {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

/**
 * The price as a card, a row and the detail show it (122.1): the great price
 * as an amount, with the walk-in price crossed out where both are filled in
 * and the walk-in price is higher. Pay what you want and free say so.
 */
export function slotPriceView(
  slot: Pick<OpenSlot, "pricePerPerson" | "currency"> & { priceUnit?: string | null; priceNote?: string | null; ticketType?: string | null } & SlotExtras,
): SlotPriceView {
  const type = slotTicketType(slot);
  const label = formatSlotPriceWithUnit(slot);
  const price = toNumber(slot.pricePerPerson);
  const walkIn = toNumber(slot.walkInPrice);
  const perUnit = slot.priceUnit !== "different" && slot.priceUnit !== "slot";
  if (type !== "paid" || !perUnit || price === null || price <= 0 || walkIn === null || walkIn <= price) {
    return { type, label, walkIn: null, discountPct: null };
  }
  const pct = Math.round(((walkIn - price) / walkIn) * 100);
  return { type, label, walkIn: formatSlotPrice(walkIn, slot.currency), discountPct: pct >= 1 ? pct : null };
}

// ── House rules (122.5) ─────────────────────────────────────────────────────

/** The slot's own house rules, else its venue's. Null when neither wrote any. */
export function slotHouseRules(slot: SlotExtras): string | null {
  const own = String(slot.houseRules ?? "").trim();
  if (own) return own;
  const venue = String(slot.venueHouseRules ?? "").trim();
  return venue || null;
}

/** How long the house rules line on a card is at most. */
export const RULES_TEASER_MAX = 60;

/**
 * The house rules in one short line for a card: the first sentence, cut at a
 * word with "…" when long; "…" too when more rules follow.
 * "Arrive 10 minutes early. Late arrivals cannot join." → "Arrive 10 minutes early…".
 */
export function houseRulesTeaser(rules: string | null | undefined, max = RULES_TEASER_MAX): string | null {
  const lines = String(rules ?? "")
    .split(/\n+/)
    .map((line) => line.replace(/^\s*[-•*·]\s*/, "").replace(/\s+/g, " ").trim())
    .filter(Boolean);
  if (!lines.length) return null;
  const text = lines.join(" ");
  const sentence = lines[0].match(/^(.+?[.!?])(?=\s|$)/)?.[1] ?? lines[0];
  if (sentence.length > max) {
    const cut = sentence.slice(0, max);
    const space = cut.lastIndexOf(" ");
    return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.!?-]+$/, "")}…`;
  }
  if (sentence.length < text.length) return `${sentence.replace(/[.!?]+$/, "")}…`;
  return sentence;
}

// ── Refund policy and cut-off (122.3, 122.4) ────────────────────────────────

/** What a non-refundable slot says (the one wording, @shared/slotRefundPolicy). */
export const NON_REFUNDABLE_LINE = NON_REFUNDABLE_TEXT;

/** The time zone of a slot's clock times: its venue's city. */
export function slotTimeZone(slot: SlotExtras): string {
  return eventTimeZone({ city: slot.venueCity ?? null } as any);
}

/**
 * The refund policy in one line (122.4), worded as the checkout and the
 * emails say it (slotPolicyText). Flexible with a start: "Flexible: free
 * cancellation until Thu 8 Jan, 16:00. …". Without one (a day with several
 * times): "… until 24 hours before the start. …".
 */
export function slotRefundLine(slot: SlotExtras, startsAt?: Date | null): string {
  return slotPolicyText(slotPolicySnapshot(slot), startsAt && !Number.isNaN(startsAt.getTime()) ? startsAt : null, slotTimeZone(slot));
}

/** When one time of a slot starts, in its venue's city. */
export function slotTimeStartsAt(slot: SlotExtras, day: string, start: string): Date {
  return slotStartsAt(day, start, slotTimeZone(slot));
}

/** "Bookings close 3 hours before the start." Null without a cut-off (122.3). */
export function slotCutoffLine(slot: SlotExtras): string | null {
  const hours = Math.floor(Number(slot.bookingCutoffHours) || 0);
  if (hours <= 0) return null;
  return `Bookings close ${hours} ${hours === 1 ? "hour" : "hours"} before the start.`;
}

/** What a full time says (122.3); one wording with the series helpers. */
export const SOLD_OUT = SLOT_SOLD_OUT;
