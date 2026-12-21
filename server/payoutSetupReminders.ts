/**
 * Ask everyone who will be owed money for an event, but has no Stripe account
 * yet, to connect one, as soon as the first paid booking comes in.
 *
 * A payout halts when a recipient has no account (so their share is never
 * kept quietly), and until now the organiser, venue or partner found out only
 * after the event, when the payout failed. One email per event and person;
 * sending again is a no-op. A venue's slots are asked about together (see
 * slotReminderKey).
 */

import { and, gte, like } from "drizzle-orm";
import { db } from "./db";
import { emailNotificationEvents, platformSettings } from "@shared/schema";
import { isSlotEventSlug } from "@shared/venueOpenSlots";
import { storage } from "./storage";
import { notificationService } from "./notifications";
import { buildDefaultRecipients } from "./payout-scheduler";

import { payoutSetupTargets } from "./payoutSetupTargets";

/** How long a venue's slots wait before they ask again. */
export const SLOT_PAYOUT_REMINDER_DAYS = 7;

/**
 * The key of a reminder about a venue's slots, or null when one went out in
 * the last 7 days. Each booked date and time of a slot is its own hidden
 * event, so a key per event mailed the venue once per date (ten mails in 13
 * minutes): for slots it is once per venue and person, then once a week while
 * nobody connects. Two bookings at once get the same key, so one mail.
 */
export async function slotReminderKey(venueId: string, userId: string, role: string, now: Date = new Date()): Promise<string | null> {
  const prefix = `payout_setup:slots:${venueId}:${userId}:${role}:`;
  const since = new Date(now.getTime() - SLOT_PAYOUT_REMINDER_DAYS * 24 * 60 * 60 * 1000);
  const [recent] = await db
    .select({ eventKey: emailNotificationEvents.eventKey })
    .from(emailNotificationEvents)
    .where(and(like(emailNotificationEvents.eventKey, `${prefix}%`), gte(emailNotificationEvents.createdAt, since)))
    .limit(1);
  return recent ? null : `${prefix}${now.toISOString().slice(0, 10)}`;
}

export async function remindPayoutAccountSetup(
  experienceId: string,
  booking: { promoterId?: string | null; commissionAmount?: string | number | null; testPayment?: boolean | null },
): Promise<number> {
  if (booking.testPayment) return 0;
  const experience = await storage.getExperience(experienceId);
  if (!experience) return 0;

  const [settings] = await db.select().from(platformSettings).limit(1);
  const platformFeePct = parseFloat(settings?.platformFeePercentage?.toString() ?? "15");
  const stored = await storage.getSplitRecipientsByExperience(experienceId);
  const recipients = stored.length > 0 ? stored : await buildDefaultRecipients(experience, platformFeePct);

  const promoterProfile = booking.promoterId ? await storage.getPromoterProfile(booking.promoterId) : undefined;
  const targets = payoutSetupTargets(recipients as any[], {
    userId: booking.promoterId ?? null,
    hasAccount: !!promoterProfile?.stripeAccountId,
    earnsCommission: Number(booking.commissionAmount || 0) > 0,
  });

  // A time of a venue's slot: one reminder for all of the venue's slots.
  const slotVenueId = isSlotEventSlug(experience.slug) ? (experience as any).linkedVenueId as string | null : null;

  let sent = 0;
  for (const target of targets) {
    try {
      const user = await storage.getUser(target.userId);
      if (!user?.email) continue;
      const eventKey = slotVenueId
        ? await slotReminderKey(slotVenueId, target.userId, target.role)
        : `payout_setup:${experienceId}:${target.userId}:${target.role}`;
      if (!eventKey) continue;
      const venueName = String((experience as any).venue || "").trim();
      await notificationService.sendPayoutSetupReminderEmail({
        to: user.email,
        firstName: user.firstName,
        eventName: slotVenueId && venueName ? `your slots at ${venueName}` : experience.title || "your event",
        role: target.role,
        setupPath: target.setupPath,
        eventKey,
      });
      sent += 1;
    } catch (error: any) {
      console.error(`[Payout Setup] Could not remind ${target.userId} for ${experienceId}:`, error?.message);
    }
  }
  return sent;
}
