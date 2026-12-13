import { eventFeeRates } from "./platformFees";
import { PAYOUT_DELAY_MS } from "./eventTime";
import { formatSlotPrice, slotMinimum, slotPaysOnline, slotTicketType, slotUnitPrice, type OpenSlot } from "./venueOpenSlots";

/**
 * What a venue receives per booking of an open slot, and when (La Huella,
 * 10 Dec; paid online since Tim, 11 Dec). A paid time is a hidden event with
 * the venue as linked venue (server/slotCheckout.ts), so the event payout
 * rules apply as they are:
 *
 *   - Great's fee is taken from the seller's side, never added for the buyer:
 *     the ticket fee of eventFeeRates (15% unless set otherwise).
 *   - The payout engine deducts no separate Stripe fee from the seller.
 *   - Add-ons from the venue's own catalog go to the venue in full: the fee is
 *     never taken from the venue's own price (bookingPlatformFeeCents).
 *   - The payout runs PAYOUT_DELAY_MS (24 hours) after the session ends.
 *   - With a minimum group nothing is charged until the minimum is reached.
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
  /** What the venue gets for one person on one time, after the fee. Null when it cannot be said in an amount. */
  perBooking: number | null;
  /** The fee in percent. */
  feePct: number;
  /** The words for the Schedule. */
  line: string;
};

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Paid and pay-what-you-want times are paid online (Tim, 11 Dec). Set false
 * to go back to agreeing the payment in the chat: the line then says so first.
 */
export const SLOT_ONLINE_PAYMENT = true;
const NOT_ONLINE_YET = "For now people pay you as agreed in the chat. Once online payment is on: ";

export function slotPayout(slot: PayoutSlot, options: { feePct?: number; onlinePayment?: boolean } = {}): SlotPayout {
  const feePct = options.feePct ?? eventFeeRates({}).ticketPlatformFeePct;
  const later = (options.onlinePayment ?? SLOT_ONLINE_PAYMENT) ? "" : NOT_ONLINE_YET;
  const when = `paid out ${payoutDelayWords()} after the session`;
  const addons = Array.isArray(slot.addons) && slot.addons.length > 0 ? " · add-ons: you get the full price" : "";
  const minimum = slotMinimum(slot) ? " · charged only once the minimum is reached" : "";
  const type = slotTicketType(slot);
  if (type === "free") {
    // A free time is booked without paying online, so its add-ons are paid at the venue.
    const extras = Array.isArray(slot.addons) && slot.addons.length > 0 ? " · people pay add-ons to you at the venue" : "";
    return { perBooking: 0, feePct, line: `Free: nothing to pay out${extras}` };
  }
  if (!slotPaysOnline(slot)) {
    return { perBooking: null, feePct, line: "Paid as you agree in the chat" };
  }
  if (type === "pwyw") {
    return { perBooking: null, feePct, line: `${later}${later ? "you" : "You"} get ${100 - feePct}% of what each person pays · ${when}${minimum}${addons}` };
  }
  const gross = slotUnitPrice(slot);
  if (!(gross > 0)) return { perBooking: null, feePct, line: "Paid as you agree in the chat" };
  const net = round2(gross * (1 - feePct / 100));
  return { perBooking: net, feePct, line: `${later}${later ? "you" : "You"} get ${formatSlotPrice(net, slot.currency)} per person · ${when}${minimum}${addons}` };
}
