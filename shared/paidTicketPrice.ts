import { toTicketNumber } from "./ticketRevenue";

/**
 * A Paid ticket has a price above 0 (Tim, 14 Dec: "Ticket price 0 can be saved
 * while the format is Paid"). Free and Pay what you want are the formats for
 * nothing or "what you like", so they stay allowed at 0.
 *
 * Checked at the Pricing step's Next, at publish in the builder and again on
 * the server at publish. A draft saved half-done is never refused for it.
 */

export const PAID_TICKET_PRICE_MESSAGE = "A paid ticket needs a price above 0, or choose Free";

type TicketLike = {
  ticketName?: string | null;
  pricingMode?: string | null;
  pricePerPerson?: number | string | null;
};

/** True for a ticket whose format is Paid (the default) and whose price is 0 or missing. */
export function isPaidTicketWithoutPrice(sku: TicketLike | null | undefined): boolean {
  if (!sku || typeof sku !== "object") return false;
  const mode = sku.pricingMode || "fixed";
  if (mode !== "fixed") return false;
  return toTicketNumber(sku.pricePerPerson) <= 0;
}

/** One message per Paid ticket without a price, naming the ticket when it has a name. */
export function paidTicketPriceProblems(skus: unknown): string[] {
  if (!Array.isArray(skus)) return [];
  const unpriced = skus.filter((sku) => isPaidTicketWithoutPrice(sku as TicketLike)) as TicketLike[];
  if (unpriced.length === 0) return [];
  if (skus.length === 1) return [PAID_TICKET_PRICE_MESSAGE];
  const messages = unpriced.map((sku) => {
    const name = String(sku.ticketName ?? "").trim();
    return name ? `${name}: ${PAID_TICKET_PRICE_MESSAGE.charAt(0).toLowerCase()}${PAID_TICKET_PRICE_MESSAGE.slice(1)}` : PAID_TICKET_PRICE_MESSAGE;
  });
  return Array.from(new Set(messages));
}

/**
 * The publish checklist's "Price Per Person" tick: the base price is set (0 is
 * fine for a free event) and no Paid ticket is still at 0.
 */
export function priceChecklistDone(pricePerPerson: unknown, skus: unknown): boolean {
  if (paidTicketPriceProblems(skus).length > 0) return false;
  if (pricePerPerson === undefined || pricePerPerson === null) return false;
  const parsed = parseFloat(String(pricePerPerson));
  return !Number.isNaN(parsed) && parsed >= 0;
}
