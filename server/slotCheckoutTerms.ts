import type { Express } from "express";
import { eq } from "drizzle-orm";
import { db } from "./db";
import { experiences, venues } from "@shared/schema";
import { eventStartsAt, eventTimeZone } from "@shared/eventTime";
import { slotUnitPrice } from "@shared/venueOpenSlots";
import {
  slotHouseRules,
  slotPolicySnapshot,
  slotPolicyText,
  slotRefundDeadline,
} from "@shared/slotRefundPolicy";
import { slotEventForExperience } from "./slotGroups";
import { slotWhenLine } from "./slotCancellationEmails";
import { isSlotDateCancelled } from "./slotDateCancellation";

/**
 * What the checkout of a venue slot time shows before the participant pays
 * (Tim, 122.4 and 122.5): the great price with the walk-in price crossed out,
 * the refund policy in plain words, the house rules (the slot's, else the
 * venue's), and the box to tick. Any other event answers { isSlot: false },
 * and its checkout is unchanged.
 *
 * The policy is the slot's as it stands now; the tick at checkout is what
 * stamps it on the payment, and from then on the booking keeps its own copy.
 */
export async function slotCheckoutTerms(experienceId: string) {
  const found = await slotEventForExperience(experienceId);
  if (!found) return { isSlot: false as const };
  const { slot, link } = found;
  const [[event], [venue]] = await Promise.all([
    db.select().from(experiences).where(eq(experiences.id, experienceId)).limit(1),
    db.select({ name: venues.name, houseRules: venues.houseRules }).from(venues).where(eq(venues.id, slot.venueId)).limit(1),
  ]);
  const day = String(link.day).slice(0, 10);
  const ticket = Array.isArray(event?.ticketSkus) ? (event!.ticketSkus as any[])[0] : null;
  const price = Number(ticket?.pricePerPerson ?? event?.pricePerPerson ?? slotUnitPrice(slot)) || 0;
  const walkIn = slot.walkInPrice == null ? null : slotUnitPrice({ ...slot, pricePerPerson: slot.walkInPrice });
  const snapshot = slotPolicySnapshot(slot);
  const startsAt = event ? eventStartsAt(event as any) : null;
  const timeZone = eventTimeZone(event as any);
  const deadline = slotRefundDeadline(snapshot, startsAt);
  return {
    isSlot: true as const,
    slotId: slot.id,
    title: slot.title,
    venueName: venue?.name ?? null,
    day,
    startTime: link.startTime,
    endTime: event?.endTime ?? slot.endTime,
    when: slotWhenLine(day, link.startTime, event?.endTime ?? slot.endTime),
    startsAt: startsAt ? startsAt.toISOString() : null,
    currency: String(slot.currency || event?.currency || "EUR").toUpperCase(),
    pricingMode: ticket?.pricingMode === "pwyw" ? "pwyw" : "fixed",
    price,
    // Shown crossed out only when it is really more than the great price.
    walkInPrice: walkIn && walkIn > price ? walkIn : null,
    refundPolicy: snapshot.refundPolicy,
    refundHours: snapshot.refundHours,
    refundUntil: deadline ? deadline.toISOString() : null,
    policyText: slotPolicyText(snapshot, startsAt, timeZone),
    houseRules: slotHouseRules(slot, venue),
    dateCancelled: event?.status === "cancelled" || (await isSlotDateCancelled(slot.id, day)),
  };
}

export function registerSlotCheckoutTermsRoutes(app: Express) {
  // Public: the same terms the slot page shows.
  app.get("/api/slot-checkout/:experienceId", async (req: any, res) => {
    try {
      res.json(await slotCheckoutTerms(String(req.params.experienceId)));
    } catch (error) {
      console.error("Error loading slot checkout terms:", error);
      res.status(500).json({ message: "Failed to load the booking terms" });
    }
  });
}
