import { eventFeeRates } from "./platformFees";
import { PAYOUT_DELAY_MS } from "./eventTime";
import { clockMinutes, formatSlotPrice, slotTicketType, type OpenSlot } from "./venueOpenSlots";

/**
 * What a venue receives per booking of an open slot, and when (La Huella,
 * 10 Dec). Only the payout rules that already exist for event tickets:
 *
 *   - Great's fee is taken from the seller's side, never added for the buyer:
 *     the ticket fee of eventFeeRates (15% unless set otherwise).
 *   - The payout engine deducts no separate Stripe fee from the seller.
 *   - Add-ons from the venue's own catalog go to the venue in full: the fee is
 *     never taken from the venue's own price (bookingPlatformFeeCents).
 *   - The payout runs PAYOUT_DELAY_MS (24 hours) after the session ends.
 *
 * Card payment for slots is not built yet (paid slots are a request in a chat),
 * so this is what the rules give once it is.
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
};

export type SlotPayout = {
  /** What the venue gets for one booking of one time, after the fee. Null when it cannot be said in an amount. */
  perBooking: number | null;
  /** The fee in percent. */
  feePct: number;
  /** The words for the Schedule. */
  line: string;
};

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** The price of one booking of one time, before the fee. */
function bookingGross(slot: PayoutSlot): number | null {
  const price = Number(slot.pricePerPerson ?? 0);
  if (!Number.isFinite(price) || price <= 0) return null;
  if (slot.priceUnit === "hour") {
    const length = Number(slot.slotMinutes) > 0
      ? Number(slot.slotMinutes)
      : clockMinutes(slot.endTime) - clockMinutes(slot.startTime);
    return length > 0 ? price * (length / 60) : null;
  }
  return price;
}

/**
 * Paid and pay-what-you-want times can't be paid online yet: Book sends the
 * venue a request and they agree the payment in the chat. Until online payment
 * for slots is built, the line says so first, then what the venue will get.
 */
export const SLOT_ONLINE_PAYMENT = false;
const NOT_ONLINE_YET = "For now people pay you as agreed in the chat. Once online payment is on: ";

export function slotPayout(slot: PayoutSlot, options: { feePct?: number; onlinePayment?: boolean } = {}): SlotPayout {
  const feePct = options.feePct ?? eventFeeRates({}).ticketPlatformFeePct;
  const later = (options.onlinePayment ?? SLOT_ONLINE_PAYMENT) ? "" : NOT_ONLINE_YET;
  const when = `paid out ${payoutDelayWords()} after the session`;
  const addons = Array.isArray(slot.addons) && slot.addons.length > 0 ? " · add-ons: you get the full price" : "";
  const type = slotTicketType(slot);
  if (type === "free") {
    // A free time is booked without paying online, so its add-ons are paid at the venue.
    const extras = Array.isArray(slot.addons) && slot.addons.length > 0 ? " · people pay add-ons to you at the venue" : "";
    return { perBooking: 0, feePct, line: `Free: nothing to pay out${extras}` };
  }
  if (type === "pwyw") {
    return { perBooking: null, feePct, line: `${later}${later ? "you" : "You"} get ${100 - feePct}% of what each person pays · ${when}${addons}` };
  }
  if (slot.priceUnit === "different") {
    return { perBooking: null, feePct, line: "Paid as you agree in the chat" };
  }
  const gross = bookingGross(slot);
  if (gross == null) return { perBooking: null, feePct, line: "Paid as you agree in the chat" };
  const net = round2(gross * (1 - feePct / 100));
  const per = slot.priceUnit === "person" || !slot.priceUnit ? "per person" : "per booking";
  return { perBooking: net, feePct, line: `${later}${later ? "you" : "You"} get ${formatSlotPrice(net, slot.currency)} ${per} · ${when}${addons}` };
}
