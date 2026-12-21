import { eq } from "drizzle-orm";
import { db } from "./db";
import { venueOpenSlots, venueSlotEvents, venues } from "@shared/schema";
import { isSlotEventSlug, slotTimes } from "@shared/venueOpenSlots";
import {
  bookingRefundPolicy,
  cityTimeLabel,
  formatSlotWhen,
  formatSlotWhenShort,
  slotHouseRules,
  slotRefundPolicyLine,
} from "@shared/slotBookingNotes";
import type { EmailInfoBlock } from "./emailTemplates";

/**
 * House rules and the refund policy in a participant's booking emails (Tim,
 * 122.5 and 122.4): the confirmation and the reminder of a venue slot carry
 * the slot's rules (else the venue's) and the policy accepted at checkout,
 * with the date and time in the venue's city. Events have neither.
 */

/** The slot behind a hidden event, as the emails need it. */
export type SlotOfBookingEmail = {
  slotId: string;
  venueId: string;
  /** The venue's public page (/v/<slug>), where the slot is booked. */
  venueSlug?: string | null;
  day: string;
  startTime: string;
  endTime: string;
  title: string;
  venueName: string;
  city: string | null;
  houseRules: string | null;
  refundPolicy: string | null;
  refundHours: number | null;
};

export type SlotBookingNotes = SlotOfBookingEmail & {
  /** "Thu 8 Jan 2027, 18:00 – 19:00" in the venue's city. */
  when: string;
  /** "Thu 8 Jan, 18:00", for a subject line. */
  whenShort: string;
  /** "Barcelona time", or null. */
  zoneLabel: string | null;
  policyLine: string;
};

/**
 * The slot of a hidden event, or null for any other event. A lookup that
 * fails returns null: an email never waits on its extras.
 */
export async function loadSlotOfEvent(
  experience: { id?: string | null; slug?: string | null; endTime?: string | null } | null | undefined,
): Promise<SlotOfBookingEmail | null> {
  if (!experience?.id || !isSlotEventSlug(experience.slug)) return null;
  try {
    const [row] = await db
      .select({
        link: venueSlotEvents,
        slot: venueOpenSlots,
        venueName: venues.name,
        venueSlug: venues.slug,
        venueCity: venues.city,
        venueRules: venues.houseRules,
      })
      .from(venueSlotEvents)
      .innerJoin(venueOpenSlots, eq(venueOpenSlots.id, venueSlotEvents.slotId))
      .innerJoin(venues, eq(venues.id, venueOpenSlots.venueId))
      .where(eq(venueSlotEvents.experienceId, experience.id))
      .limit(1);
    if (!row) return null;
    const { link, slot } = row;
    const time = slotTimes(slot).find((entry) => entry.start === link.startTime);
    return {
      slotId: slot.id,
      venueId: slot.venueId,
      venueSlug: row.venueSlug ?? null,
      day: String(link.day).slice(0, 10),
      startTime: link.startTime,
      endTime: experience.endTime || time?.end || slot.endTime,
      title: slot.title,
      venueName: row.venueName,
      city: row.venueCity ?? null,
      houseRules: slotHouseRules(slot.houseRules, row.venueRules),
      refundPolicy: slot.refundPolicy ?? null,
      refundHours: slot.refundHours ?? null,
    };
  } catch (error: any) {
    console.error("[Slot booking notes] Could not load the slot of", experience.id, error?.message || error);
    return null;
  }
}

/** What one booking's emails say: its own accepted policy, else the slot's. */
export function slotBookingNotes(
  slot: SlotOfBookingEmail | null,
  booking?: { refundPolicy?: string | null; refundHours?: number | null } | null,
): SlotBookingNotes | null {
  if (!slot) return null;
  const { policy, hours } = bookingRefundPolicy(booking, slot);
  return {
    ...slot,
    when: formatSlotWhen(slot.day, slot.startTime, slot.endTime, slot.city),
    whenShort: formatSlotWhenShort(slot.day, slot.startTime, slot.city),
    zoneLabel: cityTimeLabel(slot.city),
    policyLine: slotRefundPolicyLine({ policy, hours, day: slot.day, startTime: slot.startTime, city: slot.city }),
  };
}

/** The blocks under the receipt: house rules (only when there are any), then the policy. */
export function slotNoteBlocks(notes: SlotBookingNotes | null | undefined): EmailInfoBlock[] {
  if (!notes) return [];
  const blocks: EmailInfoBlock[] = [];
  if (notes.houseRules) blocks.push({ title: "House rules", body: notes.houseRules });
  blocks.push({ title: "Cancellation policy", body: notes.policyLine });
  return blocks;
}
