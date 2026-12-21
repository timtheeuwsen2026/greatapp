import type { Express } from "express";
import { eq } from "drizzle-orm";
import { db } from "./db";
import { platformSettings, users, venues } from "@shared/schema";
import { platformSlotFeeSettings, resolveSlotFeeSettings, type SlotFeeSettings } from "@shared/slotFees";
import { isAuthenticated } from "./supabaseAuth";

/**
 * Great's fee on a venue's paid slots, for the venue itself (Tim, point 122.8:
 * "for every slot the venue dashboard shows: great price, fee, amount the
 * venue receives"). The Schedule works out its line per slot from this with
 * @shared/slotPayout. Only the venue's owner and admin can read it; the fee is
 * set in admin.
 */

/** The venue's own fee setting, else the platform default. Null when the venue does not exist. */
export async function venueSlotFeeSettings(venueId: string): Promise<{ settings: SlotFeeSettings; own: boolean; ownerId: string | null } | null> {
  const [venue] = await db
    .select({
      createdBy: venues.createdBy,
      slotFeeType: venues.slotFeeType,
      slotFeePercent: venues.slotFeePercent,
      slotFeeFixed: venues.slotFeeFixed,
      slotFeeBands: venues.slotFeeBands,
    })
    .from(venues)
    .where(eq(venues.id, venueId))
    .limit(1);
  if (!venue) return null;
  const [platform] = await db.select().from(platformSettings).limit(1);
  const type = venue.slotFeeType;
  return {
    settings: resolveSlotFeeSettings(venue, platformSlotFeeSettings(platform)),
    own: type === "percent" || type === "fixed" || type === "bands",
    ownerId: venue.createdBy ?? null,
  };
}

export function registerVenueSlotMoneyRoutes(app: Express) {
  app.get("/api/venues/:venueId/slot-fee", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.claims?.sub || req.user?.id || null;
      if (!userId) return res.status(401).json({ message: "Unauthorized" });
      const found = await venueSlotFeeSettings(String(req.params.venueId));
      if (!found) return res.status(404).json({ message: "Venue not found" });
      if (found.ownerId !== userId) {
        const [user] = await db.select({ role: users.role }).from(users).where(eq(users.id, userId)).limit(1);
        if (user?.role !== "admin") return res.status(403).json({ message: "Only the venue can see its fee" });
      }
      res.json({ venueId: req.params.venueId, settings: found.settings, own: found.own });
    } catch (error) {
      console.error("Error loading the venue's slot fee:", error);
      res.status(500).json({ message: "Failed to load the fee" });
    }
  });
}
