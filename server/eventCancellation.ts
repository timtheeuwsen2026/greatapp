/**
 * Call an event off and give everyone their money back (Step 2, Nov 2026).
 *
 * Every paid ticket is charged at checkout, so cancelling an event has to
 * refund real money, not just let card holds lapse. Archiving stays what it
 * was (hide the event, keep the history); this is the action that refunds.
 *
 * Refused once the event's payout has gone out: the money has been shared
 * with the organiser, venue and partners, and refunding it would come out of
 * the platform balance. That needs a person, not a button.
 */

import { and, eq, inArray } from "drizzle-orm";
import { db } from "./db";
import { experiences, scheduledPayouts } from "@shared/schema";
import { storage } from "./storage";
import { notificationService } from "./notifications";
import { returnBookingMoney } from "./mvg-scheduler";
import { voidCommissionsForExperience } from "./commissionService";
import { releaseVenueDatesForExperience } from "./icalSync";
import { countsTowardsGroup } from "@shared/groupCount";
import { isLiveStripeIntentId } from "@shared/bookingCancellation";

export type CancelEventResult =
  | { ok: false; status: number; message: string }
  | { ok: true; refunded: number; freeCancelled: number; failed: Array<{ bookingId: string; message: string }> };

type CancelledBooking = Awaited<ReturnType<typeof storage.getBookingsByExperience>>[number];
type Buyer = Awaited<ReturnType<typeof storage.getUser>>;

export type CancelEventOptions = {
  /**
   * Tells each buyer instead of the usual "event cancelled" email: a venue
   * slot date says it was cancelled by the venue, with the date and time
   * (server/slotDateCancellation.ts). `held` is a card hold that was released
   * rather than money refunded.
   */
  notifyBuyer?: (args: { booking: CancelledBooking; buyer: Buyer; paid: boolean; held: boolean; amountLabel: string }) => Promise<unknown>;
};

/**
 * A venue slot booking the participant cancelled without a refund
 * (keepPaymentOnCancel, 122.4): its money is still held for the venue. When
 * the venue then calls the date off, nobody is paid for it, so it is refunded
 * with everyone else's.
 */
function isKeptPayment(booking: CancelledBooking): boolean {
  return !!(booking as any).keepPaymentOnCancel && booking.depositStatus !== "refunded";
}

function euros(amount: unknown, currency: string): string {
  const value = Number(amount) || 0;
  try {
    return new Intl.NumberFormat("en-GB", { style: "currency", currency: currency.toUpperCase() }).format(value);
  } catch {
    return `€${value.toFixed(2)}`;
  }
}

export async function cancelEventAndRefund(experienceId: string, reason: string, options: CancelEventOptions = {}): Promise<CancelEventResult> {
  const experience = await storage.getExperience(experienceId);
  if (!experience) return { ok: false, status: 404, message: "Event not found" };

  const paidOut = await db
    .select({ id: scheduledPayouts.id })
    .from(scheduledPayouts)
    .where(and(eq(scheduledPayouts.experienceId, experienceId), inArray(scheduledPayouts.status, ["completed", "processing"] as any)));
  if (paidOut.length > 0) {
    return { ok: false, status: 409, message: "This event's payout has already gone out, so it cannot be refunded automatically." };
  }

  const now = new Date();
  await db
    .update(experiences)
    .set({ status: "cancelled", cancellationReason: reason, cancelledAt: now } as any)
    .where(eq(experiences.id, experienceId));
  await db
    .update(scheduledPayouts)
    .set({ status: "cancelled", errorMessage: `Event cancelled: ${reason}`, processedAt: now })
    .where(and(eq(scheduledPayouts.experienceId, experienceId), inArray(scheduledPayouts.status, ["pending", "failed"] as any)));
  await voidCommissionsForExperience(experienceId);
  await releaseVenueDatesForExperience(experienceId).catch(() => undefined);
  await storage.closeVenueDealsForCancelledEvent(experienceId).catch(() => undefined);

  const currency = (experience.currency || "eur").toLowerCase();
  const result = { ok: true as const, refunded: 0, freeCancelled: 0, failed: [] as Array<{ bookingId: string; message: string }> };
  const bookings = (await storage.getBookingsByExperience(experienceId))
    .filter((booking) => countsTowardsGroup(booking) || isKeptPayment(booking));

  for (const booking of bookings) {
    const paid = Number(booking.amount) > 0 && !!booking.stripePaymentIntentId;
    // Still only held on the card (a minimum group not reached): released, not refunded.
    const held = paid && ["pending", "deposit_authorized"].includes(String(booking.status)) && !booking.depositCapturedAt;
    try {
      // A development sandbox payment never reached Stripe: nothing to return.
      const onStripe = isLiveStripeIntentId(booking.stripePaymentIntentId) || isLiveStripeIntentId(booking.balancePaymentIntentId);
      if (paid && onStripe) await returnBookingMoney(booking as any);
      await storage.markBookingAsRefunded(booking.id);
      if (paid) result.refunded += 1;
      else result.freeCancelled += 1;

      const buyer = booking.userId ? await storage.getUser(booking.userId) : undefined;
      if (options.notifyBuyer) {
        await options.notifyBuyer({ booking, buyer, paid, held, amountLabel: euros(booking.amount, currency) })
          .catch((error: any) => console.error(`[Event Cancel] Notice for booking ${booking.id} failed:`, error?.message));
      } else if (buyer?.email) {
        await notificationService.sendBookingCancelledEmail({
          to: buyer.email,
          firstName: buyer.firstName,
          eventName: experience.title,
          outcome: paid ? "refunded" : "cancelled",
          amountLabel: euros(booking.amount, currency),
          bookingId: booking.id,
        }).catch((error: any) => console.error(`[Event Cancel] Email to ${buyer.email} failed:`, error?.message));
      }
    } catch (error: any) {
      // Left as it was, so the cleanup run (or this button again) retries it.
      result.failed.push({ bookingId: booking.id, message: error?.message || "Refund failed" });
      console.error(`[Event Cancel] Could not refund booking ${booking.id}:`, error?.message);
    }
  }

  console.log(`[Event Cancel] ${experienceId} cancelled: ${result.refunded} refunded, ${result.freeCancelled} free places cancelled, ${result.failed.length} failed`);
  return result;
}
