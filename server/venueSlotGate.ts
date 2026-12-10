import { eq } from "drizzle-orm";
import { venueOpenSlots, venues } from "@shared/schema";
import { db } from "./db";

/**
 * Slots only on approved venues (Tim, 10 Dec). Events and the swipe cards
 * only list slots of approved venues, so a slot saved on a venue that is
 * waiting for approval, was not approved or was removed showed in the
 * venue's Schedule and nowhere else. The venue now hears why at once.
 */

export const VENUE_WAITING_MESSAGE = "Your venue is waiting for approval. You can open slots once it is approved.";
export const VENUE_NOT_APPROVED_MESSAGE =
  "This venue is not approved, so its slots can't show in Events. Pick your approved venue, or edit this one and send it for review again.";
export const VENUE_REMOVED_MESSAGE = "This venue was removed. Pick another venue to open slots.";

/** Why slots can't be opened on this venue, or null when they can. */
export function slotVenueRefusal(venue: { approved?: boolean | null; status?: string | null; archivedAt?: Date | string | null }): string | null {
  if (venue.archivedAt || venue.status === "archived") return VENUE_REMOVED_MESSAGE;
  // The same test as the public slot list (currentSlots): approved.
  if (venue.approved === true) return null;
  if (venue.status === "rejected") return VENUE_NOT_APPROVED_MESSAGE;
  return VENUE_WAITING_MESSAGE;
}

/**
 * For POST /api/venue-open-slots (venue from the body) and PUT
 * /api/venue-open-slots/:id (venue of the slot). Answers 409 and returns true
 * when the venue is not approved. An unknown venue or slot is left to the
 * handler, which answers 404.
 */
export async function refuseSlotOnUnapprovedVenue(req: any, res: any): Promise<boolean> {
  const fields = { approved: venues.approved, status: venues.status, archivedAt: venues.archivedAt };
  let venue: { approved: boolean | null; status: string | null; archivedAt: Date | null } | undefined;
  if (req.params?.id) {
    [venue] = await db
      .select(fields)
      .from(venueOpenSlots)
      .innerJoin(venues, eq(venueOpenSlots.venueId, venues.id))
      .where(eq(venueOpenSlots.id, String(req.params.id)))
      .limit(1);
  } else if (req.body?.venueId) {
    [venue] = await db.select(fields).from(venues).where(eq(venues.id, String(req.body.venueId))).limit(1);
  }
  const refusal = venue ? slotVenueRefusal(venue) : null;
  if (!refusal) return false;
  res.status(409).json({ message: refusal });
  return true;
}
