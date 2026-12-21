import { bookingPlatformFeeCents } from "./platformFees";
import { PAYOUT_DELAY_MS } from "./eventTime";
import { DEFAULT_SLOT_FEE_SETTINGS, slotFeeFor, type SlotFeeBand, type SlotFeeSettings } from "./slotFees";
import { formatSlotPrice, slotMinimum, slotPaysOnline, slotTicketType, slotUnitPrice, type OpenSlot } from "./venueOpenSlots";

/**
 * What a venue receives for its open slots, and when (La Huella, 10 Dec; paid
 * online since Tim, 11 Dec; Great's own fee on slots since point 122).
 *
 *   - The participant pays the great price and nothing on top. Great's fee
 *     comes out of it: the venue's own fee setting in admin, else the
 *     platform default (@shared/slotFees: by default €2 up to €14.99, €4 up to
 *     €30, €6 above, per spot).
 *   - The payout engine deducts no separate Stripe fee from the venue.
 *   - Add-ons from the venue's own catalog go to the venue in full: the fee is
 *     never taken from the venue's own price.
 *   - The payout runs PAYOUT_DELAY_MS (24 hours) after the session ends, for
 *     every paid spot, no-shows included (122.8).
 *   - With a minimum group nothing is charged until the minimum is reached.
 *
 * The venue sees, per slot and per booking: the great price, Great's fee and
 * what it receives (122.8). Events keep hiding the platform fee from venues.
 */

const HOUR_MS = 60 * 60 * 1000;

/** "1 day", "2 days", "12 hours". */
export function payoutDelayWords(ms: number = PAYOUT_DELAY_MS): string {
  const hours = Math.round(ms / HOUR_MS);
  if (hours % 24 === 0) {
    const days = hours / 24;
    return `${days} ${days === 1 ? "day" : "days"}`;
  }
  return `${hours} ${hours === 1 ? "hour" : "hours"}`;
}

type PayoutSlot = Pick<OpenSlot, "pricePerPerson" | "currency" | "startTime" | "endTime"> & {
  priceUnit?: string | null;
  ticketType?: string | null;
  slotMinutes?: number | null;
  addons?: OpenSlot["addons"];
  minPeople?: number | null;
};

export type SlotPayout = {
  /** The great price one person pays for one time. Null when it cannot be said in an amount. */
  price: number | null;
  /** Great's fee on it. */
  fee: number | null;
  /** What the venue receives for one person on one time, after the fee. */
  perBooking: number | null;
  /** The words for the Schedule. */
  line: string;
};

/**
 * Paid and pay-what-you-want times are paid online (Tim, 11 Dec). Set false
 * to go back to agreeing the payment in the chat: the line then says so first.
 */
export const SLOT_ONLINE_PAYMENT = true;
const NOT_ONLINE_YET = "For now people pay you as agreed in the chat. Once online payment is on: ";

/** "€2 up to €14.99, €4 up to €30, €6 above". */
export function formatFeeBands(bands: SlotFeeBand[], currency?: string | null): string {
  let previous: number | null = null;
  return bands
    .map((band) => {
      const fee = formatSlotPrice(band.fee, currency);
      const words: string = band.maxPrice === null
        ? previous === null ? fee : `${fee} above ${formatSlotPrice(previous, currency)}`
        : `${fee} up to ${formatSlotPrice(band.maxPrice, currency)}`;
      if (band.maxPrice !== null) previous = band.maxPrice;
      return words;
    })
    .join(", ");
}

/** Great's fee on a pay-what-you-want slot, where the amount depends on what each person pays. */
function pwywFeeWords(settings: SlotFeeSettings, currency?: string | null): string {
  if (settings.type === "percent") return `You receive ${round2(100 - settings.percent)}% of what each person pays (Great's fee ${round2(settings.percent)}%)`;
  const per = settings.unit === "booking" ? "per booking" : "per person";
  if (settings.type === "fixed") return `You receive what each person pays, minus Great's fee of ${formatSlotPrice(settings.fixed, currency)} ${per}`;
  return `You receive what each person pays, minus Great's fee ${per} by amount: ${formatFeeBands(settings.bands, currency)}`;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** "€4", "€16.50", and "€0" (formatSlotPrice says Free for 0). */
export function moneyAmount(value: number, currency?: string | null): string {
  const v = round2(Math.max(0, Number(value) || 0));
  if (v > 0) return formatSlotPrice(v, currency);
  return formatSlotPrice(1, currency).replace("1", "0");
}
const amount = moneyAmount;

/**
 * The Schedule's line for one slot (122.8): "Great price €20 · Great's fee €4
 * · You receive €16 per person · paid out 1 day after the session". `feeSettings`:
 * the venue's resolved fee (resolveSlotFeeSettings); without, the platform default.
 */
export function slotPayout(slot: PayoutSlot, options: { feeSettings?: SlotFeeSettings | null; onlinePayment?: boolean } = {}): SlotPayout {
  const settings = options.feeSettings ?? DEFAULT_SLOT_FEE_SETTINGS;
  const later = (options.onlinePayment ?? SLOT_ONLINE_PAYMENT) ? "" : NOT_ONLINE_YET;
  const when = `paid out ${payoutDelayWords()} after the session`;
  const addons = Array.isArray(slot.addons) && slot.addons.length > 0 ? " · add-ons: you get the full price" : "";
  const minimum = slotMinimum(slot) ? " · charged only once the minimum is reached" : "";
  const type = slotTicketType(slot);
  if (type === "free") {
    // A free time is booked without paying online, so its add-ons are paid at the venue.
    const extras = Array.isArray(slot.addons) && slot.addons.length > 0 ? " · people pay add-ons to you at the venue" : "";
    return { price: 0, fee: 0, perBooking: 0, line: `Free: nothing to pay out${extras}` };
  }
  if (!slotPaysOnline(slot)) {
    return { price: null, fee: null, perBooking: null, line: "Paid as you agree in the chat" };
  }
  if (type === "pwyw") {
    return { price: null, fee: null, perBooking: null, line: `${later}${pwywFeeWords(settings, slot.currency)} · ${when}${minimum}${addons}` };
  }
  const gross = slotUnitPrice(slot);
  if (!(gross > 0)) return { price: null, fee: null, perBooking: null, line: "Paid as you agree in the chat" };
  const split = slotFeeFor(gross, 1, settings);
  const per = settings.type !== "percent" && settings.unit === "booking"
    ? " for one person (Great's fee is once per booking)"
    : " per person";
  return {
    price: split.gross,
    fee: split.fee,
    perBooking: split.venueAmount,
    line: `${later}Great price ${formatSlotPrice(split.gross, slot.currency)} · Great's fee ${amount(split.fee, slot.currency)} · You receive ${amount(split.venueAmount, slot.currency)}${per} · ${when}${minimum}${addons}`,
  };
}

// ── Per booking (122.8) ─────────────────────────────────────────────────────

type Money = string | number | null | undefined;

/** The booking columns the venue's money on a slot booking is worked out from. */
export type SlotBookingLike = {
  status?: string | null;
  cancelledAt?: string | Date | null;
  /** Cancelled by the participant without a refund: the venue is still paid (122.4). */
  keepPaymentOnCancel?: boolean | null;
  testPayment?: boolean | null;
  /** Disputed with the bank: left out of the payout until the dispute is won. */
  disputedAt?: string | Date | null;
  ticketQuantity?: number | null;
  amount?: Money;
  totalPrice?: Money;
  addonTotal?: Money;
  addonItems?: unknown;
  ticketPlatformFeePct?: Money;
  addonPlatformFeePct?: Money;
  /** Great's fee written at checkout (122.1). Null on older bookings. */
  platformFeeAmount?: Money;
};

export type SlotBookingMoney = {
  /** The great price paid for the spots (pay what you want: what was paid), add-ons not included. */
  paid: number;
  /** Great's fee. */
  fee: number;
  /** What the venue receives: the great price after the fee, plus its add-ons in full. */
  venueAmount: number;
  /** Of venueAmount, the add-ons. */
  addons: number;
  spots: number;
  /** Counted and paid out: paid (no-shows included), or cancelled without a refund. Not a test, not refunded, not disputed. */
  counts: boolean;
  /** The fee as written at checkout, or worked out from the booking's ticket fee percentage (older bookings). */
  feeFrom: "checkout" | "percent";
};

const PAID = new Set(["confirmed", "fully_paid", "deposit_paid"]);
const toCents = (value: Money): number => {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? Math.max(0, Math.round(n * 100)) : 0;
};

/**
 * Whether a slot booking's money is paid out to the venue: the payout's own
 * rule (isPayoutBooking in server/payoutRules.ts), so the venue's money view
 * never counts what the payout leaves out.
 */
export function slotBookingCounts(booking: SlotBookingLike): boolean {
  if (booking.testPayment || booking.disputedAt) return false;
  const status = String(booking.status || "");
  if (status === "refunded") return false;
  if (booking.cancelledAt || status === "cancelled") return !!booking.keepPaymentOnCancel;
  return PAID.has(status);
}

/**
 * The money of one slot booking as the venue sees it: from the fee written at
 * checkout (bookings.platform_fee_amount) when there is one, else from the
 * booking's ticket fee percentage as the payout has always worked it out.
 */
export function slotBookingMoney(booking: SlotBookingLike): SlotBookingMoney {
  const grossC = toCents(booking.totalPrice ?? booking.amount);
  const addonC = Math.min(grossC, toCents(booking.addonTotal));
  const stored = booking.platformFeeAmount !== null && booking.platformFeeAmount !== undefined && booking.platformFeeAmount !== "";
  const feeC = Math.min(grossC, stored ? toCents(booking.platformFeeAmount) : bookingPlatformFeeCents(booking as any));
  return {
    paid: (grossC - addonC) / 100,
    fee: feeC / 100,
    venueAmount: (grossC - feeC) / 100,
    addons: addonC / 100,
    spots: Math.max(0, Number(booking.ticketQuantity) || 0),
    counts: slotBookingCounts(booking),
    feeFrom: stored ? "checkout" : "percent",
  };
}

export type SlotMoneyTotals = { paid: number; fee: number; venueAmount: number; addons: number; spots: number; bookings: number };

/** Totals over the bookings whose money counts (one time, one date or one slot). */
export function slotMoneyTotals(list: SlotBookingMoney[]): SlotMoneyTotals {
  const counted = list.filter((money) => money.counts);
  const sum = (key: "paid" | "fee" | "venueAmount" | "addons") =>
    counted.reduce((total, money) => total + Math.round(money[key] * 100), 0) / 100;
  return {
    paid: sum("paid"),
    fee: sum("fee"),
    venueAmount: sum("venueAmount"),
    addons: sum("addons"),
    spots: counted.reduce((total, money) => total + money.spots, 0),
    bookings: counted.length,
  };
}

/** "Great price €40 · Great's fee €8 · You receive €32". */
export function slotMoneyLine(totals: Pick<SlotMoneyTotals, "paid" | "fee" | "venueAmount" | "addons">, currency?: string | null): string {
  const extras = totals.addons > 0 ? ` (add-ons ${amount(totals.addons, currency)} included)` : "";
  return `Great price ${amount(totals.paid, currency)} · Great's fee ${amount(totals.fee, currency)} · You receive ${amount(totals.venueAmount, currency)}${extras}`;
}

/**
 * The order sheet rows of one slot time with the venue's money on each, and
 * the totals of the time (122.8). Rows keep their order; a row without its
 * booking gets no money.
 */
export function slotOrdersWithMoney<R extends { bookingId: string }>(
  rows: R[],
  bookings: Array<SlotBookingLike & { id: string }>,
): { orders: Array<R & { money: SlotBookingMoney | null }>; totals: SlotMoneyTotals } {
  const byId = new Map(bookings.map((booking) => [booking.id, booking]));
  const orders = rows.map((row) => {
    const booking = byId.get(row.bookingId);
    return { ...row, money: booking ? slotBookingMoney(booking) : null };
  });
  return { orders, totals: slotMoneyTotals(orders.map((row) => row.money).filter((money): money is SlotBookingMoney => !!money)) };
}
