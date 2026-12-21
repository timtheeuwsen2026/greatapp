import { vi } from "vitest";
import { isSlotEventSlug, slotTimeFullMessage } from "@shared/venueOpenSlots";
import { SLOT_DATE_CANCELLED_MESSAGE, SLOT_TIME_GONE_MESSAGE } from "@shared/slotRefundPolicy";

/**
 * What create-payment-intent and createBookingForUser use to tell a venue
 * slot time that closed or was let go while someone was paying (122.2–122.4),
 * for tests that run those routes with routeFunction. The refund of a late
 * payment on such a time is recorded, not run.
 */
export const slotRouteDeps = {
  isSlotEventSlug,
  slotTimeFullMessage,
  SLOT_DATE_CANCELLED_MESSAGE,
  SLOT_TIME_GONE_MESSAGE,
  cancelEventAndRefund: vi.fn(async () => ({ ok: true, refunded: 0, freeCancelled: 0, failed: [] })),
};
