import type { Express } from "express";
import { eq } from "drizzle-orm";
import { db } from "./db";
import { creatorProfiles, venues } from "@shared/schema";
import { inCity } from "@shared/cities";
import { toCommunityCard, toPlaceCard, type CommunityCard, type PlaceCard } from "@shared/collabBoardCards";
import { isAuthenticated } from "./supabaseAuth";

/**
 * Collab board as cards (Tim, point 9; board ST3): communities as cards for
 * venues, places as cards for communities. The one-tap request is a deal room
 * (POST /api/deal-rooms), opened from the client with the card's ids.
 */
export function registerCollabBoardCardRoutes(app: Express) {
  app.get("/api/collab/board-cards", isAuthenticated, async (req: any, res) => {
    try {
      const userId: string | null = req.user?.claims?.sub || req.user?.id || null;
      const city = typeof req.query.city === "string" && req.query.city ? req.query.city : null;

      const [communityRows, placeRows] = await Promise.all([
        db.select().from(creatorProfiles).where(eq(creatorProfiles.completed, true)).limit(500),
        db.select().from(venues).where(eq(venues.approved, true)).limit(500),
      ]);

      const myProfile = userId ? communityRows.find((row) => row.userId === userId) ?? null : null;
      const myVenueRows = userId
        ? await db.select({ id: venues.id, name: venues.name, status: venues.status, userId: venues.createdBy })
          .from(venues).where(eq(venues.createdBy, userId))
        : [];

      const communities: CommunityCard[] = communityRows
        .filter((row) => row.userId !== userId && inCity(row.city || row.location, city))
        .map((row) => toCommunityCard(row as any));
      const places: PlaceCard[] = placeRows
        .filter((row) => row.createdBy !== userId && inCity(row.city, city))
        .map((row) => toPlaceCard(row as any))
        .filter((card): card is PlaceCard => !!card);

      const side = myVenueRows.length > 0 && !myProfile ? "venue" : myProfile && myVenueRows.length === 0 ? "community" : myProfile ? "both" : "none";

      res.json({
        side,
        me: {
          communityName: myProfile?.displayName ?? null,
          venues: myVenueRows.filter((venue) => venue.status !== "draft").map((venue) => ({ id: venue.id, name: venue.name, userId: venue.userId })),
        },
        communities: communities.slice(0, 120),
        places: places.slice(0, 120),
      });
    } catch (error) {
      console.error("Error loading collab board cards:", error);
      res.status(500).json({ message: "Could not load the collab board" });
    }
  });
}
