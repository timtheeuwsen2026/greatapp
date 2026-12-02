import type { Express } from "express";
import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { db } from "./db";
import { collabIdeas, experienceDrafts, experiences, ideaJoins, savedEvents, users } from "@shared/schema";
import { inCity } from "@shared/cities";
import { sanitiseDateOptions, sanitisePickedOptions, tallyDateVotes, type IdeaDateOption } from "@shared/ideaDates";
import { starterMetaOf } from "@shared/starterIdeas";
import { isAuthenticated } from "./supabaseAuth";

/**
 * Ideas looking for people (Tim, 29 and 30 Nov; boards U2f, SW2, U7, U8, SW4).
 *
 * "Post idea" in the idea flow shows the idea on Events, where anyone can say
 * "I'm in" and tick the dates that work for them: that is the vote. It is not a
 * booking and costs nothing. The owner sees who can do which date and picks one.
 */

export type PublicIdea = {
  id: string;
  title: string;
  description: string | null;
  city: string | null;
  place: string | null;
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
  /** The dates people vote on (board L1b). */
  dateOptions: IdeaDateOption[];
  /** Votes per option id. */
  votes: Record<string, number>;
  /** What this viewer ticked. */
  myPicks: string[];
  chosenOptionId: string | null;
  /** A platform starter idea (ST2), and who hosts it now (null: nobody yet). */
  isStarter: boolean;
  hasHost: boolean;
};

export type IdeaDetail = PublicIdea & {
  /** First name and photo of the people who are in, newest last. */
  people: Array<{ firstName: string; photoUrl: string | null }>;
  /** Owner only (board U8): who can do which date. */
  picksByPerson?: Array<{ firstName: string; pickedOptionIds: string[] }>;
  /** Owner only: the draft behind it, for "Turn it into an event". */
  experienceDraftId?: string | null;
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
  const joins = await db
    .select({ ideaId: ideaJoins.collabIdeaId, userId: ideaJoins.userId, picked: ideaJoins.pickedOptionIds })
    .from(ideaJoins)
    .where(inArray(ideaJoins.collabIdeaId, ids));
  const byIdea = new Map<string, typeof joins>();
  for (const join of joins) byIdea.set(join.ideaId, [...(byIdea.get(join.ideaId) ?? []), join]);

  return rows.map((row) => {
    const options = sanitiseDateOptions(row.dateOptions);
    const ideaJoinsList = byIdea.get(row.id) ?? [];
    const mineJoin = viewerId ? ideaJoinsList.find((join) => join.userId === viewerId) : undefined;
    // A starter idea has no draft: its activity lives on the idea (ST1).
    const starter = starterMetaOf(row);
    const votes: Record<string, number> = {};
    for (const { option, votes: count } of tallyDateVotes(options, ideaJoinsList.map((join) => ({ pickedOptionIds: join.picked as string[] })))) {
      votes[option.id] = count;
    }
    return {
      id: row.id,
      title: row.title,
      description: row.description ?? null,
      city: row.city ?? null,
      place: row.place ?? row.region ?? null,
      photoUrl: row.photoUrl ?? null,
      activity: row.activity ?? starter?.activity ?? null,
      category: row.category ?? starter?.group ?? null,
      estimatedStart: row.estimatedStart ? new Date(row.estimatedStart).toISOString() : null,
      estimatedEnd: row.estimatedEnd ? new Date(row.estimatedEnd).toISOString() : null,
      groupSizeMin: row.groupSizeMin ?? null,
      groupSizeMax: row.groupSizeMax ?? null,
      posterFirstName: row.isStarter && !row.hostUserId ? null : (row.posterFirstName ?? null),
      posterPhotoUrl: row.isStarter && !row.hostUserId ? null : (row.posterPhotoUrl ?? null),
      joinCount: ideaJoinsList.length,
      joinedByMe: !!mineJoin,
      mine: !!viewerId && (row.posterId === viewerId || row.hostUserId === viewerId),
      dateOptions: options,
      votes,
      myPicks: sanitisePickedOptions(options, mineJoin?.picked),
      chosenOptionId: row.chosenOptionId ?? null,
      isStarter: !!row.isStarter,
      hasHost: !!row.hostUserId,
    };
  });
}

const ideaColumns = {
  id: collabIdeas.id,
  posterId: collabIdeas.posterId,
  title: collabIdeas.title,
  description: collabIdeas.description,
  city: collabIdeas.city,
  region: collabIdeas.region,
  place: experienceDrafts.location,
  photoUrl: collabIdeas.photoUrl,
  estimatedStart: collabIdeas.estimatedStart,
  estimatedEnd: collabIdeas.estimatedEnd,
  groupSizeMin: collabIdeas.groupSizeMin,
  groupSizeMax: collabIdeas.groupSizeMax,
  createdAt: collabIdeas.createdAt,
  dateOptions: collabIdeas.dateOptions,
  chosenOptionId: collabIdeas.chosenOptionId,
  isStarter: collabIdeas.isStarter,
  typeDetails: collabIdeas.typeDetails,
  hostUserId: collabIdeas.hostUserId,
  experienceDraftId: collabIdeas.experienceDraftId,
  openToPeople: collabIdeas.openToPeople,
  status: collabIdeas.status,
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
    .select({ ...ideaColumns, joinedAt: ideaJoins.createdAt })
    .from(ideaJoins)
    .innerJoin(collabIdeas, eq(collabIdeas.id, ideaJoins.collabIdeaId))
    .leftJoin(experienceDrafts, eq(experienceDrafts.id, collabIdeas.experienceDraftId))
    .leftJoin(users, eq(users.id, collabIdeas.posterId))
    .where(eq(ideaJoins.userId, userId))
    .orderBy(desc(ideaJoins.createdAt));
  return describeIdeas(rows, userId);
}

/** One idea, with who is in and (for its owner) who can do which date. Null when not shown. */
export async function getIdeaDetail(id: string, viewerId: string | null): Promise<IdeaDetail | null> {
  const [row] = await db
    .select(ideaColumns)
    .from(collabIdeas)
    .leftJoin(experienceDrafts, eq(experienceDrafts.id, collabIdeas.experienceDraftId))
    .leftJoin(users, eq(users.id, collabIdeas.posterId))
    .where(eq(collabIdeas.id, id));
  if (!row) return null;
  const owner = !!viewerId && (row.posterId === viewerId || row.hostUserId === viewerId);
  if (!row.openToPeople && !owner) return null;
  const [idea] = await describeIdeas([row], viewerId);
  const people = await db
    .select({ firstName: users.firstName, photoUrl: users.profileImageUrl, picked: ideaJoins.pickedOptionIds })
    .from(ideaJoins)
    .innerJoin(users, eq(users.id, ideaJoins.userId))
    .where(eq(ideaJoins.collabIdeaId, id))
    .orderBy(ideaJoins.createdAt);
  return {
    ...idea,
    people: people.map((person) => ({ firstName: person.firstName || "Someone", photoUrl: person.photoUrl ?? null })),
    ...(owner ? {
      picksByPerson: people.map((person) => ({
        firstName: person.firstName || "Someone",
        pickedOptionIds: sanitisePickedOptions(idea.dateOptions, person.picked),
      })),
      experienceDraftId: row.experienceDraftId ?? null,
    } : {}),
  };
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

  // The idea page (board SW3 for ideas, U8 for its owner).
  app.get("/api/ideas/:id", async (req: any, res) => {
    try {
      const idea = await getIdeaDetail(req.params.id, signedInId(req));
      if (!idea) return res.status(404).json({ message: "This idea is not open any more" });
      res.json(idea);
    } catch (error) {
      console.error("Error loading an idea:", error);
      res.status(500).json({ message: "Could not load this idea" });
    }
  });

  // "I'm in", with the dates that work (the vote). Saying it again changes the dates.
  app.post("/api/ideas/:id/join", isAuthenticated, async (req: any, res) => {
    try {
      const userId = signedInId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });
      const [idea] = await db
        .select({ id: collabIdeas.id, posterId: collabIdeas.posterId, hostUserId: collabIdeas.hostUserId, openToPeople: collabIdeas.openToPeople, dateOptions: collabIdeas.dateOptions })
        .from(collabIdeas)
        .where(and(eq(collabIdeas.id, req.params.id), stillOpen()));
      if (!idea || !idea.openToPeople) return res.status(404).json({ message: "This idea is no longer open" });
      if (idea.posterId === userId || idea.hostUserId === userId) return res.status(400).json({ message: "It's your own idea, so you're in already" });
      const options = sanitiseDateOptions(idea.dateOptions);
      const picked = sanitisePickedOptions(options, req.body?.pickedOptionIds);
      // With more than one date to choose from, the dates are the point of saying I'm in.
      if (options.length > 1 && picked.length === 0) {
        return res.status(400).json({ message: "Tick at least one date that works for you." });
      }
      const pickedOptionIds = options.length === 1 ? [options[0].id] : picked;
      const [already] = await db
        .select({ id: ideaJoins.id })
        .from(ideaJoins)
        .where(and(eq(ideaJoins.collabIdeaId, idea.id), eq(ideaJoins.userId, userId)));
      await db
        .insert(ideaJoins)
        .values({ collabIdeaId: idea.id, userId, pickedOptionIds })
        .onConflictDoUpdate({ target: [ideaJoins.collabIdeaId, ideaJoins.userId], set: { pickedOptionIds } });
      if (!already) {
        try {
          await hooks.onJoin?.(userId, idea.id);
        } catch (hookError) {
          console.error("I'm in saved, but the follow-up failed:", hookError);
        }
      }
      const detail = await getIdeaDetail(idea.id, userId);
      res.json({ joined: true, joinCount: detail?.joinCount ?? null, idea: detail });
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

  // The owner picks the date (board SW4). Null takes the choice back.
  app.post("/api/ideas/:id/choose", isAuthenticated, async (req: any, res) => {
    try {
      const userId = signedInId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });
      const [idea] = await db
        .select({ id: collabIdeas.id, posterId: collabIdeas.posterId, hostUserId: collabIdeas.hostUserId, dateOptions: collabIdeas.dateOptions })
        .from(collabIdeas)
        .where(eq(collabIdeas.id, req.params.id));
      if (!idea) return res.status(404).json({ message: "Not found" });
      if (idea.posterId !== userId && idea.hostUserId !== userId) return res.status(403).json({ message: "Only the idea's owner can pick the date" });
      const optionId = req.body?.optionId == null ? null : String(req.body.optionId);
      if (optionId && !sanitiseDateOptions(idea.dateOptions).some((option) => option.id === optionId)) {
        return res.status(400).json({ message: "That date is not one of the options" });
      }
      await db.update(collabIdeas).set({ chosenOptionId: optionId, updatedAt: new Date() }).where(eq(collabIdeas.id, idea.id));
      res.json(await getIdeaDetail(idea.id, userId));
    } catch (error) {
      console.error("Error picking the date:", error);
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
