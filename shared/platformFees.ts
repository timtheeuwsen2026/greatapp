import { venuePricedAddonCents } from './addonChoices';
type Money = string | number | null | undefined;
export type EventFeeRates = { ticketPlatformFeePct: number; addonPlatformFeePct: number };
export type FeeRateSource = {
  ticketPlatformFeePct?: Money; addonPlatformFeePct?: Money; platformPct?: Money;
};
export function feePercentage(value: Money, fallback: number): number {
  if (value === null || value === undefined || value === '') return fallback;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 && number <= 100 ? number : fallback;
}
export function eventFeeRates(event: FeeRateSource = {}, defaultTicketPct = 15): EventFeeRates {
  return {
    ticketPlatformFeePct: feePercentage(event.ticketPlatformFeePct, feePercentage(event.platformPct, defaultTicketPct)),
    addonPlatformFeePct: feePercentage(event.addonPlatformFeePct, 0),
  };
}
export function platformFeeCents(ticketCents: number, addonCents: number, rates: EventFeeRates): number {
  return Math.round(Math.max(0, ticketCents) * rates.ticketPlatformFeePct / 100)
    + Math.round(Math.max(0, addonCents) * rates.addonPlatformFeePct / 100);
}
/**
 * Great's fee in money, as written on the booking at checkout (venue slots,
 * point 122.1), in cents. Null when the booking has none: an event booking, or
 * one made before fees were stored, which keeps its percentage.
 */
export function storedPlatformFeeCents(booking: { platformFeeAmount?: Money }): number | null {
  const value = booking.platformFeeAmount;
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? Math.round(number * 100) : null;
}
export function bookingPlatformFeeCents(booking: FeeRateSource & {
  totalPrice?: Money; amount?: Money; addonTotal?: Money; addonItems?: unknown;
  isDepositOnly?: boolean | null; balancePaid?: boolean | null; platformFeeAmount?: Money;
}, defaultTicketPct = 15, collectedOnly = false): number {
  const full = Math.max(0, Math.round(Number(booking.totalPrice ?? booking.amount ?? 0) * 100));
  const collected = collectedOnly && booking.isDepositOnly && !booking.balancePaid
    ? Math.min(full, Math.max(0, Math.round(Number(booking.amount || 0) * 100))) : full;
  const addon = Math.min(full, Math.max(0, Math.round(Number(booking.addonTotal || 0) * 100)));
  const collectedAddon = full > 0 ? Math.round(addon * collected / full) : 0;
  // A venue slot booking carries its fee in money (122.1): it is what Great
  // takes, whatever the event's percentage. Never more than the ticket money
  // collected, so the venue's add-on price is never touched by it.
  const stored = storedPlatformFeeCents(booking);
  if (stored !== null) {
    const scaled = full > 0 && collected < full ? Math.round(stored * collected / full) : stored;
    return Math.min(scaled, Math.max(0, collected - collectedAddon));
  }
  // A product priced from the venue's discount is charged the fee on the
  // organiser's markup only: the venue's discounted price is the deal the venue
  // agreed to, and the fee never comes out of it. Every other add-on is charged
  // on the whole sale, as it was when it was sold.
  const venuePart = Math.min(addon, venuePricedAddonCents(booking.addonItems).venue);
  const collectedFeeable = full > 0 ? Math.round((addon - venuePart) * collected / full) : 0;
  // Old payments predate separate rates. Their original gross fee stays intact.
  const rates = {
    ticketPlatformFeePct: feePercentage(booking.ticketPlatformFeePct, defaultTicketPct),
    addonPlatformFeePct: feePercentage(booking.addonPlatformFeePct, defaultTicketPct),
  };
  return platformFeeCents(collected - collectedAddon, collectedFeeable, rates);
}
export function feeSnapshotFromMetadata(metadata: Record<string, string> = {}, legacyPct = 15): EventFeeRates {
  return {
    ticketPlatformFeePct: feePercentage(metadata.ticketPlatformFeePct, legacyPct),
    addonPlatformFeePct: feePercentage(metadata.addonPlatformFeePct, legacyPct),
  };
}
export function withoutEventFeeOverrides<T extends Record<string, any>>(input: T): T {
  const { ticketPlatformFeePct, addonPlatformFeePct, platformFeesUpdatedBy, platformFeesUpdatedAt, ...safe } = input;
  return safe as T;
}
