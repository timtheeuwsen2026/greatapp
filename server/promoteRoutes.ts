import type { Express } from "express";
import { and, asc, eq, gte, isNull, or } from "drizzle-orm";
import { db } from "./db";
import { experiences } from "@shared/schema";
import { isLivePromotableEvent, promoteRewardFor, type PromoteEvent } from "@shared/promoteEvents";
import { storage } from "./storage";

/**
 * GET /api/promote/events: the event cards at the top of the Promote page
 * (/promoter). Public, so a logged-out visitor sees what they could earn before
 * being asked to log in for their own link. Only what a public event page
 * already shows goes out: title, photo, date, place and the referral reward.
 */
export function registerPromoteRoutes(app: Express) {
  app.get("/api/promote/events", async (_req, res) => {
    try {
      // A day of slack: the exact "has it started" check runs per event in its
      // own city's time below.
      const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
      const rows = await db
        .select()
        .from(experiences)
        .where(and(
          or(eq(experiences.status, "approved"), eq(experiences.status, "published")),
          or(isNull(experiences.hiddenFromPublic), eq(experiences.hiddenFromPublic, false)),
          isNull(experiences.archivedAt),
          or(gte(experiences.startDate, since), gte(experiences.endDate, since)),
        ))
        .orderBy(asc(experiences.startDate), asc(experiences.startTime))
        .limit(200);

      const now = new Date();
      const live = await Promise.all(rows.map(async (row) => {
        const progress = await storage.getMVGProgress(row.id);
        return isLivePromotableEvent(row, Number(progress.current_participants) || 0, now) ? row : null;
      }));

      const events: PromoteEvent[] = live
        .filter((row): row is NonNullable<typeof row> => row !== null)
        .map((row) => ({
          id: row.id,
          slug: row.slug ?? null,
          title: row.title,
          coverImageUrl: row.coverImageUrl ?? null,
          startDate: row.startDate ? new Date(row.startDate).toISOString() : null,
          startTime: row.startTime ?? null,
          location: row.location ?? null,
          city: row.city ?? null,
          venueName: row.venue || row.manualVenueName || null,
          currency: String(row.currency || "EUR").toUpperCase(),
          reward: promoteRewardFor(row as any),
        }));

      res.json(events);
    } catch (error) {
      console.error("Error listing events to promote:", error);
      res.status(500).json({ message: "Failed to load events" });
    }
  });
}
