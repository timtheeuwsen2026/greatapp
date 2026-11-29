import type { Express } from "express";
import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { db } from "./db";
import { collabIdeas, experienceDrafts, experiences, ideaJoins, savedEvents, users } from "@shared/schema";
import { inCity } from "@shared/cities";
import { isAuthenticated } from "./supabaseAuth";

/**
 * Ideas looking for people (Tim, 29 Nov; boards U2f and PL1).
 *
 * "Post idea" in the idea flow shows the idea on Events, where anyone can say
 * "I'm in". That is not a booking and costs nothing: it tells the organiser who
 * would come, and the idea shows on that person's Plan.
 */

export type PublicIdea = {
  id: string;
  title: string;
  description: string | null;
  city: string | null;
  photoUrl: string | null;
  activity: string | null;
  category: string | null;
  estimatedStart: string | null;
  estimatedEnd: string | null;
  groupSizeMin: number | null;
  groupSizeMax: number | null;
  /** First name only, as everywhere people are shown to people. */
  posterFirstName: string | null;
  posterPhotoUrl: string | null;
  joinCount: number;
  joinedByMe: boolean;
  mine: boolean;
};

/** The signed-in account, never the development fallback: a stranger must not become someone. */
function signedInId(req: any): string | null {
  return req.user?.claims?.sub || req.user?.id || null;
}

const stillOpen = () => and(
  eq(collabIdeas.status, "open"),
  or(isNull(collabIdeas.expiresAt), sql`${collabIdeas.expiresAt} > NOW()`),
  or(isNull(collabIdeas.estimatedEnd), sql`${collabIdeas.estimatedEnd} >= NOW()`),
);

async function describeIdeas(rows: any[], viewerId: string | null): Promise<PublicIdea[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const counts = await db
    .select({ ideaId: ideaJoins.collabIdeaId, count: sql<number>`count(*)::int` })
    .from(ideaJoins)
    .where(inArray(ideaJoins.collabIdeaId, ids))
    .groupBy(ideaJoins.collabIdeaId);
  const countOf = new Map(counts.map((row) => [row.ideaId, Number(row.count)]));
  const mineJoined = viewerId
    ? new Set((await db
      .select({ ideaId: ideaJoins.collabIdeaId })
      .from(ideaJoins)
      .where(and(eq(ideaJoins.userId, viewerId), inArray(ideaJoins.collabIdeaId, ids))))
      .map((row) => row.ideaId))
    : new Set<string>();

  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    description: row.description ?? null,
    city: row.city ?? null,
    photoUrl: row.photoUrl ?? null,
    activity: row.activity ?? null,
    category: row.category ?? null,
    estimatedStart: row.estimatedStart ? new Date(row.estimatedStart).toISOString() : null,
    estimatedEnd: row.estimatedEnd ? new Date(row.estimatedEnd).toISOString() : null,
    groupSizeMin: row.groupSizeMin ?? null,
    groupSizeMax: row.groupSizeMax ?? null,
    posterFirstName: row.posterFirstName ?? null,
    posterPhotoUrl: row.posterPhotoUrl ?? null,
    joinCount: countOf.get(row.id) ?? 0,
    joinedByMe: mineJoined.has(row.id),
    mine: !!viewerId && row.posterId === viewerId,
  }));
}

const ideaColumns = {
  id: collabIdeas.id,
  posterId: collabIdeas.posterId,
  title: collabIdeas.title,
  description: collabIdeas.description,
  city: collabIdeas.city,
  photoUrl: collabIdeas.photoUrl,
  estimatedStart: collabIdeas.estimatedStart,
  estimatedEnd: collabIdeas.estimatedEnd,
  groupSizeMin: collabIdeas.groupSizeMin,
  groupSizeMax: collabIdeas.groupSizeMax,
  createdAt: collabIdeas.createdAt,
  activity: experienceDrafts.activity,
  category: experienceDrafts.category,
  posterFirstName: users.firstName,
  posterPhotoUrl: users.profileImageUrl,
};

/** Open ideas shown to people, soonest first, then newest. */
export async function getPublicIdeas(options: { city?: string | null; viewerId?: string | null; limit?: number } = {}): Promise<PublicIdea[]> {
  const rows = await db
    .select(ideaColumns)
    .from(collabIdeas)
    .leftJoin(experienceDrafts, eq(experienceDrafts.id, collabIdeas.experienceDraftId))
    .leftJoin(users, eq(users.id, collabIdeas.posterId))
    .where(and(eq(collabIdeas.openToPeople, true), stillOpen()))
    .orderBy(sql`${collabIdeas.estimatedStart} ASC NULLS LAST`, desc(collabIdeas.createdAt))
    .limit(Math.min(options.limit ?? 60, 200));
  const inTheCity = rows.filter((row) => inCity(row.city, options.city ?? null));
  return describeIdeas(inTheCity, options.viewerId ?? null);
}

/** The ideas this person said "I'm in" to, still open or not (their Plan shows both). */
export async function getJoinedIdeas(userId: string): Promise<PublicIdea[]> {
  const rows = await db
    .select({ ...ideaColumns, status: collabIdeas.status, joinedAt: ideaJoins.createdAt })
    .from(ideaJoins)
    .innerJoin(collabIdeas, eq(collabIdeas.id, ideaJoins.collabIdeaId))
    .leftJoin(experienceDrafts, eq(experienceDrafts.id, collabIdeas.experienceDraftId))
    .leftJoin(users, eq(users.id, collabIdeas.posterId))
    .where(eq(ideaJoins.userId, userId))
    .orderBy(desc(ideaJoins.createdAt));
  return describeIdeas(rows, userId);
}

export function registerIdeaRoutes(app: Express, hooks: { onJoin?: (userId: string, ideaId: string) => Promise<void> | void } = {}) {
  app.get("/api/ideas/open", async (req: any, res) => {
    try {
      const city = typeof req.query.city === "string" ? req.query.city : null;
      res.json(await getPublicIdeas({ city, viewerId: signedInId(req) }));
    } catch (error) {
      // An empty list rather than an error: Events simply shows no ideas.
      console.error("Error listing ideas for people:", error);
      res.json([]);
    }
  });

  app.get("/api/ideas/joined", isAuthenticated, async (req: any, res) => {
    try {
      const userId = signedInId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });
      res.json(await getJoinedIdeas(userId));
    } catch (error) {
      console.error("Error listing joined ideas:", error);
      res.status(500).json({ message: "Could not load your ideas" });
    }
  });

  app.post("/api/ideas/:id/join", isAuthenticated, async (req: any, res) => {
    try {
      const userId = signedInId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });
      const [idea] = await db
        .select({ id: collabIdeas.id, posterId: collabIdeas.posterId, openToPeople: collabIdeas.openToPeople })
        .from(collabIdeas)
        .where(and(eq(collabIdeas.id, req.params.id), stillOpen()));
      if (!idea || !idea.openToPeople) return res.status(404).json({ message: "This idea is no longer open" });
      if (idea.posterId === userId) return res.status(400).json({ message: "It's your own idea, so you're in already" });
      const inserted = await db
        .insert(ideaJoins)
        .values({ collabIdeaId: idea.id, userId })
        .onConflictDoNothing()
        .returning({ id: ideaJoins.id });
      if (inserted.length > 0) {
        try {
          await hooks.onJoin?.(userId, idea.id);
        } catch (hookError) {
          console.error("I'm in saved, but the follow-up failed:", hookError);
        }
      }
      const [described] = await getPublicIdeas({ viewerId: userId, limit: 200 }).then((list) => list.filter((entry) => entry.id === idea.id));
      res.json({ joined: true, joinCount: described?.joinCount ?? null });
    } catch (error) {
      console.error("Error saying I'm in:", error);
      res.status(500).json({ message: "Could not save that. Try again." });
    }
  });

  app.delete("/api/ideas/:id/join", isAuthenticated, async (req: any, res) => {
    try {
      const userId = signedInId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });
      await db.delete(ideaJoins).where(and(eq(ideaJoins.collabIdeaId, req.params.id), eq(ideaJoins.userId, userId)));
      res.json({ joined: false });
    } catch (error) {
      console.error("Error leaving an idea:", error);
      res.status(500).json({ message: "Could not save that. Try again." });
    }
  });
}

/**
 * Saved events (Tim, 29 Nov): a swipe right on Events, Cards view. Listed on
 * Plan. A bookmark only, never a booking.
 */
export function registerSavedEventRoutes(app: Express) {
  app.get("/api/saved-events", isAuthenticated, async (req: any, res) => {
    try {
      const userId = signedInId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });
      const rows = await db
        .select({
          id: experiences.id,
          slug: experiences.slug,
          title: experiences.title,
          startDate: experiences.startDate,
          endDate: experiences.endDate,
          startTime: experiences.startTime,
          endTime: experiences.endTime,
          location: experiences.location,
          status: experiences.status,
          savedAt: savedEvents.createdAt,
        })
        .from(savedEvents)
        .innerJoin(experiences, eq(experiences.id, savedEvents.experienceId))
        .where(eq(savedEvents.userId, userId))
        .orderBy(desc(savedEvents.createdAt));
      res.json(rows);
    } catch (error) {
      console.error("Error listing saved events:", error);
      res.status(500).json({ message: "Could not load your saved events" });
    }
  });

  app.post("/api/saved-events/:experienceId", isAuthenticated, async (req: any, res) => {
    try {
      const userId = signedInId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });
      const [event] = await db.select({ id: experiences.id }).from(experiences).where(eq(experiences.id, req.params.experienceId));
      if (!event) return res.status(404).json({ message: "That event is not there any more" });
      await db.insert(savedEvents).values({ userId, experienceId: event.id }).onConflictDoNothing();
      res.json({ saved: true });
    } catch (error) {
      console.error("Error saving an event:", error);
      res.status(500).json({ message: "Could not save that. Try again." });
    }
  });

  app.delete("/api/saved-events/:experienceId", isAuthenticated, async (req: any, res) => {
    try {
      const userId = signedInId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });
      await db.delete(savedEvents).where(and(eq(savedEvents.userId, userId), eq(savedEvents.experienceId, req.params.experienceId)));
      res.json({ saved: false });
    } catch (error) {
      console.error("Error removing a saved event:", error);
      res.status(500).json({ message: "Could not save that. Try again." });
    }
  });
}
