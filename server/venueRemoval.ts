import { eq, sql } from "drizzle-orm";
import { venues } from "@shared/schema";
import { db } from "./db";

/**
 * Delete means delete (Tim, 10 Dec). "Delete venue" used to reject the venue
 * instead: approved off, status "rejected", one more rejection counted, so a
 * deleted venue came back as a rejected one and could never be removed.
 *
 * Now a venue that nothing points at is removed for real. One that events,
 * offers, deal rooms, slots, availability or anything else still points at is
 * archived: kept for those records, hidden from every public, owner and admin
 * list, with no rejection. Reject stays a separate admin action with notes.
 */

/** Every record that can point at a venue: [table, column, what it is]. */
export const VENUE_REFERENCES: ReadonlyArray<readonly [string, string, string]> = [
  ["experiences", "linked_venue_id", "events"],
  ["experience_venues", "venue_id", "event links"],
  ["experience_drafts", "selected_venue_id", "event drafts"],
  ["venue_offers", "venue_id", "offers"],
  ["venue_contracts", "venue_id", "contracts"],
  ["deal_rooms", "venue_id", "deal rooms"],
  ["collab_idea_responses", "venue_id", "idea replies"],
  ["venue_invites", "claimed_venue_id", "invites"],
  ["venue_open_slots", "venue_id", "slots"],
  ["venue_availability", "venue_id", "availability"],
  ["venue_flash_deals", "venue_id", "flash deals"],
  ["venue_inventory", "venue_id", "inventory"],
];

export type VenueRemoval = {
  outcome: "deleted" | "archived";
  /** How many records of each kind still point at the venue. */
  references: Record<string, number>;
};

function isForeignKeyViolation(error: any): boolean {
  return error?.code === "23503" || error?.cause?.code === "23503";
}

/** How many records of each kind point at the venue (kinds with none are left out). */
export async function venueReferences(venueId: string): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const [table, column, label] of VENUE_REFERENCES) {
    try {
      // Table and column names are the constants above, never input.
      const result: any = await db.execute(
        sql`select count(*)::int as count from ${sql.raw(`"${table}"`)} where ${sql.raw(`"${column}"`)} = ${venueId}`,
      );
      const count = Number(result?.rows?.[0]?.count ?? 0);
      if (count > 0) counts[label] = count;
    } catch (error: any) {
      // 42P01 / 42703: a table or column this database does not have yet.
      if (error?.code !== "42P01" && error?.code !== "42703" && error?.cause?.code !== "42P01") throw error;
    }
  }
  return counts;
}

/** Hidden everywhere, kept for the records that point at it. Not a rejection. */
export async function archiveVenue(venueId: string): Promise<void> {
  await db
    .update(venues)
    .set({ status: "archived", approved: false, archivedAt: new Date(), updatedAt: new Date() } as any)
    .where(eq(venues.id, venueId));
}

/** Delete the venue, or archive it when anything still points at it. */
export async function removeVenue(venueId: string): Promise<VenueRemoval> {
  const references = await venueReferences(venueId);
  if (Object.keys(references).length === 0) {
    try {
      await db.delete(venues).where(eq(venues.id, venueId));
      return { outcome: "deleted", references };
    } catch (error) {
      // A record this list does not know about still points here: archive.
      if (!isForeignKeyViolation(error)) throw error;
    }
  }
  await archiveVenue(venueId);
  return { outcome: "archived", references };
}

/** What the person who removed it reads. */
export function venueRemovalMessage(removal: VenueRemoval): string {
  if (removal.outcome === "deleted") return "Venue deleted.";
  const kinds = Object.keys(removal.references);
  return kinds.length
    ? `Venue removed. It is kept in the background because ${kinds.join(", ")} still point at it, and it no longer shows anywhere.`
    : "Venue removed. It is kept in the background for its records and no longer shows anywhere.";
}
