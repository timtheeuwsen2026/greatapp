/**
 * The small line under Book on an event page: how the payment is taken and
 * what happens to the money. A venue slot time (its hidden event, slot-…)
 * says its own refund policy (122.4), never the general free cancellation:
 * a non-refundable slot must not read as refundable. Until its policy has
 * loaded it says nothing about cancelling.
 */
export function bookingReassurance(input: {
  paid: boolean;
  refundedIfNoGroup: boolean;
  startsAt: Date | null;
  slot: boolean;
  slotPolicy?: string | null;
  now?: number;
}): string {
  const now = input.now ?? Date.now();
  const cancelling = input.slot
    ? input.slotPolicy || null
    : input.startsAt && input.startsAt.getTime() - now > 24 * 60 * 60 * 1000
      ? "free cancellation up to 24h before"
      : null;
  return [
    input.paid ? "Secure payment with Stripe" : null,
    input.refundedIfNoGroup ? "refunded if the group doesn't form" : null,
    cancelling,
  ].filter(Boolean).join(" · ");
}
