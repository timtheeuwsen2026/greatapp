import cron from 'node-cron';
import { db } from './db';
import { experiences, bookings } from '../shared/schema';
import { eq, and, lte, isNull, ne, or, inArray } from 'drizzle-orm';
import { stripe } from './stripeClient';
import { notificationService } from './notifications';
import { broadcastMVGUpdate } from './websocket';
import { storage } from './storage';
import { scheduleExperiencePayout } from './payout-scheduler';
import { lockCommissionsForExperience, voidCommissionsForExperience } from './commissionService';
import { sumBookingPayoutGrossCents } from './payoutRules';
import { releaseVenueDatesForExperience } from './icalSync';
import {
  calculateMvgDeadline,
  DEFAULT_MVG_DEADLINE_DAYS,
  isMvgDeadlineDue,
  MVG_DEADLINE_FAILURE_REASON,
  MVG_PREPUBLICATION_FAILURE_REASON,
} from './mvgDeadlineRules';
import { processFreeSlotMinimums, slotGroupProgress } from './slotGroups';

export function startMVGDeadlineScheduler() {
  cron.schedule('*/15 * * * *', async () => {
    console.log('[MVG Scheduler] Checking for expired MVG deadlines...');
    await processMVGDeadlines();
    await cleanupOrphanedPendingBookings();
    // Free open slot times with a minimum (Tim, 11 Dec): not events, so checked apart.
    await processFreeSlotMinimums().catch((error) => console.error('[Slot minimum] Check failed:', error));
  });

  // Run immediately on startup so no deadline is missed after a server restart
  setImmediate(async () => {
    console.log('[MVG Scheduler] Running startup check...');
    await processMVGDeadlines();
    await cleanupOrphanedPendingBookings();
  });
  
  console.log('[MVG Scheduler] Started - checking every 15 minutes');
}

export async function processMVGDeadlines(): Promise<{
  processed: number;
  captured: number;
  refunded: number;
  skipped: number;
  errors: number;
}> {
  const results = {
    processed: 0,
    captured: 0,
    refunded: 0,
    skipped: 0,
    errors: 0
  };
  
  try {
    const now = new Date();

    // Older publish flows dropped the absolute deadline. Restore those records
    // with the documented seven-day default so they enter the normal lifecycle.
    const missingDeadlineExperiences = await db
      .select()
      .from(experiences)
      .where(
        and(
          eq(experiences.mvgStatus, 'pending'),
          eq(experiences.requireMinimumParticipants, true),
          inArray(experiences.status, ['pending_approval', 'approved', 'published'] as any),
          isNull(experiences.mvgDeadline),
          isNull(experiences.mvgResolvedAt),
          isNull(experiences.mvgFailedAt),
        ),
      );

    for (const experience of missingDeadlineExperiences) {
      await db
        .update(experiences)
        .set({
          mvgDeadline: calculateMvgDeadline(
            experience as any,
            DEFAULT_MVG_DEADLINE_DAYS,
          ),
          updatedAt: now,
        })
        .where(eq(experiences.id, experience.id));
    }

    if (missingDeadlineExperiences.length > 0) {
      console.log(`[MVG Scheduler] Restored ${missingDeadlineExperiences.length} missing deadlines with the ${DEFAULT_MVG_DEADLINE_DAYS}-day default`);
    }
    
    const eligibleExperiences = await db
      .select()
      .from(experiences)
      .where(
        and(
          eq(experiences.mvgStatus, 'pending'),
          eq(experiences.requireMinimumParticipants, true),
          inArray(experiences.status, ['pending_approval', 'approved', 'published'] as any),
          lte(experiences.mvgDeadline, now),
          isNull(experiences.mvgResolvedAt),
          isNull(experiences.mvgFailedAt)
        )
      );
    
    console.log(`[MVG Scheduler] Found ${eligibleExperiences.length} experiences with expired deadlines`);
    
    for (const experience of eligibleExperiences) {
      try {
        const resolution = await processMVGExperienceDeadline(experience.id, now);

        if (resolution === 'met') {
          results.captured++;
        } else if (resolution === 'failed') {
          results.refunded++;
        } else {
          results.skipped++;
          continue;
        }
        
        results.processed++;
        
      } catch (error) {
        console.error(`[MVG Scheduler] Error processing experience ${experience.id}:`, error);
        results.errors++;
      }
    }
    
    console.log(`[MVG Scheduler] Completed: ${results.processed} processed, ${results.captured} captured, ${results.refunded} refunded, ${results.errors} errors`);
    
  } catch (error) {
    console.error('[MVG Scheduler] Fatal error:', error);
  }
  
  return results;
}

export async function processMVGExperienceDeadline(
  experienceId: string,
  now = new Date(),
): Promise<'met' | 'failed' | 'skipped'> {
  const experience = await storage.getExperience(experienceId);
  const eligibleStatuses = new Set(['pending_approval', 'approved', 'published']);

  if (
    !experience ||
    !eligibleStatuses.has(experience.status || '') ||
    !isMvgDeadlineDue(experience, now)
  ) {
    return 'skipped';
  }

  await db
    .update(experiences)
    .set({ mvgLastCheckedAt: now })
    .where(eq(experiences.id, experience.id));

  const mvgProgress = await storage.getMVGProgress(experience.id);
  // An open slot whose minimum counts per day: all of that day's times are one
  // group, so the day total decides for each of their events (Tim, 11 Dec).
  const slotDay = await slotGroupProgress(experience.id, { perDayOnly: true });
  const met = slotDay ? slotDay.met : mvgProgress.mvg_met;
  console.log(`[MVG Scheduler] Experience ${experience.id}: ${slotDay ? `${slotDay.count}/${slotDay.minimum} for the day` : `${mvgProgress.current_participants}/${mvgProgress.minimum_participants}`} (MVG ${met ? 'MET' : 'NOT MET'})`);

  if (met) {
    await processMVGSuccess(experience.id);
    return 'met';
  }

  const failureReason = experience.status === 'pending_approval'
    ? MVG_PREPUBLICATION_FAILURE_REASON
    : MVG_DEADLINE_FAILURE_REASON;
  await processMVGFailure(experience.id, failureReason);
  return 'failed';
}

export async function processMVGSuccess(experienceId: string) {
  console.log(`[MVG Scheduler] Processing MVG SUCCESS for experience ${experienceId}`);
  
  const eligibleBookings = await storage.getEligibleDepositsForCapture(experienceId);
  console.log(`[MVG Scheduler] Found ${eligibleBookings.length} bookings to capture`);
  
  let capturedCount = 0;
  let stripeFailedCount = 0;
  
  for (const booking of eligibleBookings) {
    try {
      // The list above can be minutes old by the time a booking's turn comes.
      // An attendee who cancelled meanwhile has had their hold released;
      // capturing it would fail, and confirming it would bring the place back.
      const current = await storage.getBooking(booking.id);
      if (!current || current.cancelledAt || ['cancelled', 'refunded', 'failed'].includes(String(current.status))) {
        console.log(`[MVG Scheduler] Booking ${booking.id} was cancelled before capture - skipping`);
        continue;
      }

      let capturedNow = false;
      if (!booking.stripePaymentIntentId) {
        console.warn(`[MVG Scheduler] Booking ${booking.id} has no payment intent - marking as confirmed`);
      } else {
        try {
          await stripe.paymentIntents.capture(booking.stripePaymentIntentId);
          capturedNow = true;
          console.log(`[MVG Scheduler] Stripe capture successful for booking ${booking.id}`);
        } catch (stripeError: any) {
          console.error(`[MVG Scheduler] Stripe capture failed for booking ${booking.id}: ${stripeError.message}`);
          stripeFailedCount++;
        }
      }

      // Refused only for a booking cancelled after the check above. The
      // attendee's own cancel puts a booking back as confirmed when it sees
      // this capture land, but if its release had already failed for another
      // reason, the money is now taken for a place nobody holds.
      const marked = await storage.markDepositAsCaptured(booking.id);
      if (!marked) {
        if (capturedNow) {
          console.error(`[CRITICAL] [MVG Scheduler] Captured ${booking.stripePaymentIntentId} for booking ${booking.id}, which was cancelled meanwhile - check whether it needs refunding`);
        } else {
          console.log(`[MVG Scheduler] Booking ${booking.id} was cancelled before it could be confirmed - skipping`);
        }
        continue;
      }
      capturedCount++;
      console.log(`[MVG Scheduler] Marked booking ${booking.id} as captured in DB`);
      
    } catch (error: any) {
      console.error(`[MVG Scheduler] Failed to update booking ${booking.id}:`, error.message);
    }
  }
  
  const experience = await storage.getExperience(experienceId);
  if (!experience?.endDate) {
    throw new Error(`Cannot complete MVG success for ${experienceId}: event end date is missing`);
  }

  // Charged at checkout (`fully_paid`) counts as much as captured here.
  const confirmedBookings = await storage.getPaidBookings(experienceId);
  const grossCents = sumBookingPayoutGrossCents(confirmedBookings);

  // Schedule before leaving pending so a database failure remains retryable.
  await scheduleExperiencePayout(experienceId, new Date(experience.endDate), grossCents);

  await lockCommissionsForExperience(experienceId);
  await db
    .update(experiences)
    .set({
      mvgStatus: 'met',
      mvgResolvedAt: new Date()
    })
    .where(eq(experiences.id, experienceId));

  console.log(`[MVG Scheduler] MVG SUCCESS complete: ${capturedCount} captured, ${stripeFailedCount} Stripe failures`);

  // Send MVG confirmed notifications to all participants
  // A spot cancelled without a refund is paid out but is nobody's place any more.
  await notificationService.sendMVGConfirmedNotification(experience, confirmedBookings.filter((booking) => booking.status !== 'cancelled'));

  const mvgProgress = await storage.getMVGProgress(experienceId);
  broadcastMVGUpdate({
    trip_id: experienceId,
    seats_taken: mvgProgress.current_participants,
    funded_amount: parseFloat(experience.price || '0') * mvgProgress.current_participants,
    funded_percent: 100,
    participants: []
  });
}

/**
 * Give a booking's money back: refund what was charged, release what is only
 * held. Covers the deposit's balance payment too. Idempotency keys make a
 * retried run refund nothing twice.
 */
export async function returnBookingMoney(booking: { id: string; stripePaymentIntentId: string | null; balancePaymentIntentId?: string | null }): Promise<void> {
  const intentIds = [booking.stripePaymentIntentId, booking.balancePaymentIntentId]
    .filter((id): id is string => !!id && id.startsWith('pi_'));
  for (const intentId of intentIds) {
    const intent = await stripe.paymentIntents.retrieve(intentId);
    if (intent.status === 'requires_capture' || intent.status === 'requires_payment_method'
      || intent.status === 'requires_confirmation' || intent.status === 'requires_action') {
      await stripe.paymentIntents.cancel(intentId);
    } else if (intent.status === 'succeeded') {
      try {
        await stripe.refunds.create(
          { payment_intent: intentId, reason: 'requested_by_customer', metadata: { bookingId: booking.id, reason: 'minimum_group_not_reached' } },
          { idempotencyKey: `mvg-failed-refund:${intentId}` },
        );
      } catch (error: any) {
        // Refunded already (by an earlier run or by hand): the money is back.
        if (error?.code !== 'charge_already_refunded') throw error;
      }
    } else if (intent.status === 'processing') {
      throw new Error(`Payment ${intentId} is still processing - try again later`);
    }
    // canceled: nothing was taken.
  }
}

async function processMVGFailure(experienceId: string, failureReason: string) {
  console.log(`[MVG Scheduler] Processing MVG FAILURE for experience ${experienceId}`);
  
  const eligibleBookings = await storage.getEligibleBookingsForRefund(experienceId);
  console.log(`[MVG Scheduler] Found ${eligibleBookings.length} bookings to refund`);
  
  let refundedCount = 0;
  let stripeFailedCount = 0;
  
  const refundedBookings: typeof eligibleBookings = [];
  const cancelledBookings: typeof eligibleBookings = [];
  const failedBookings: typeof eligibleBookings = [];
  
  for (const booking of eligibleBookings) {
    try {
      if (!booking.stripePaymentIntentId) {
        console.warn(`[MVG Scheduler] Booking ${booking.id} has no payment intent - marking as cancelled`);
      } else {
        try {
          // Charged at checkout now, so most of these are refunds; an older
          // booking may still be a hold, which is released instead.
          await returnBookingMoney(booking);
          console.log(`[MVG Scheduler] Money returned for booking ${booking.id}`);
          refundedBookings.push(booking);
        } catch (stripeError: any) {
          console.error(`[MVG Scheduler] Refund failed for booking ${booking.id}: ${stripeError.message}`);
          cancelledBookings.push(booking);
          stripeFailedCount++;
          // Left as it is, so the next run tries again rather than marking a
          // booking refunded whose money never went back.
          continue;
        }
      }
      
      await storage.markBookingAsRefunded(booking.id);
      refundedCount++;
      console.log(`[MVG Scheduler] Marked booking ${booking.id} as refunded in DB`);
      
    } catch (error: any) {
      console.error(`[MVG Scheduler] Failed to update booking ${booking.id}:`, error.message);
      failedBookings.push(booking);
    }
  }
  
  await db
    .update(experiences)
    .set({
      status: 'cancelled',
      mvgStatus: 'failed',
      mvgFailedAt: new Date(),
      cancellationReason: failureReason,
      cancelledAt: new Date(),
      currentParticipants: 0
    })
    .where(eq(experiences.id, experienceId));
  // The event is off, so stop holding the venue's dates against it.
  await releaseVenueDatesForExperience(experienceId);
  // The event will not take place: its venue deals end with it (66.10b).
  await storage.closeVenueDealsForCancelledEvent(experienceId).catch(() => undefined);
  await voidCommissionsForExperience(experienceId);
  
  const experience = await storage.getExperience(experienceId);
  if (experience) {
    await notificationService.sendMVGFailedNotification(experience, refundedBookings, cancelledBookings, failedBookings);
  }
  
  console.log(`[MVG Scheduler] MVG FAILURE complete: ${refundedCount} refunded, ${stripeFailedCount} Stripe failures, ${failedBookings.length} DB failures`);
  
  broadcastMVGUpdate({
    trip_id: experienceId,
    seats_taken: 0,
    funded_amount: 0,
    funded_percent: 0,
    participants: []
  });
}

// Cleanup pass: finds 'pending' bookings on already-cancelled experiences and refunds them.
// This handles cases where the MVG failure was processed before the status fix,
// leaving orphaned pending bookings that the original query missed.
export async function cleanupOrphanedPendingBookings(): Promise<void> {
  try {
    const orphaned = await db
      .select({
        bookingId: bookings.id,
        paymentIntentId: bookings.stripePaymentIntentId,
        balancePaymentIntentId: bookings.balancePaymentIntentId,
        experienceId: bookings.experienceId,
      })
      .from(bookings)
      .innerJoin(experiences, eq(bookings.experienceId, experiences.id))
      .where(
        and(
          or(
            eq(bookings.status, 'pending'),
            eq(bookings.status, 'deposit_authorized'),
            // Charged at checkout: refunded here when the group failed and the
            // failure run could not refund it (Stripe down, still processing).
            and(
              inArray(bookings.status, ['deposit_paid', 'fully_paid'] as any),
              eq(experiences.mvgStatus, 'failed'),
            ),
          ),
          eq(experiences.status, 'cancelled'),
          isNull(bookings.cancelledAt),
          isNull(bookings.depositCapturedAt)
        )
      );

    if (orphaned.length === 0) return;

    console.log(`[MVG Cleanup] Found ${orphaned.length} orphaned pending booking(s) on cancelled experiences`);

    for (const row of orphaned) {
      try {
        if (row.paymentIntentId) {
          try {
            await returnBookingMoney({ id: row.bookingId, stripePaymentIntentId: row.paymentIntentId, balancePaymentIntentId: row.balancePaymentIntentId });
            console.log(`[MVG Cleanup] Money returned for booking ${row.bookingId}`);
          } catch (stripeErr: any) {
            // Try again on the next run rather than mark it refunded.
            console.warn(`[MVG Cleanup] Could not return money for ${row.bookingId}: ${stripeErr.message}`);
            continue;
          }
        }
        await storage.markBookingAsRefunded(row.bookingId);
        console.log(`[MVG Cleanup] Marked booking ${row.bookingId} as cancelled/refunded`);
      } catch (err: any) {
        console.error(`[MVG Cleanup] Failed for booking ${row.bookingId}:`, err.message);
      }
    }
  } catch (err: any) {
    console.error('[MVG Cleanup] Error during orphan cleanup:', err.message);
  }
}
