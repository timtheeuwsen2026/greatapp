import type { Express } from "express";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { db } from "./db";
import { collabIdeas, ideaJoins, users } from "@shared/schema";
import { inCity, liveCityByName, LIVE_CITIES } from "@shared/cities";
import { sanitiseDateOptions, sanitisePickedOptions, type IdeaDateOption } from "@shared/ideaDates";
import {
  readStarterInput,
  rollMoments,
  STARTER_POSTER_ROLE,
  STARTER_SEEDS,
  starterMetaOf,
  todayIn,
  upcomingMoments,
  type StarterMeta,
} from "@shared/starterIdeas";
import { isAuthenticated } from "./supabaseAuth";

/**
 * Platform starter ideas (Tim, point 9; boards ST1 and ST2).
 *
 *  - Admin (ST1): /api/admin/starter-ideas — list, create, edit, delete,
 *    switch on or off per city, fill a city with the ten ideas of the board,
 *    move the moments forward.
 *  - Host (ST2): POST /api/ideas/:id/host — someone takes a starter idea as
 *    host, first come. DELETE releases it (the host, or an admin).
 *  - Board (ST3): GET /api/starter-ideas?city= — starter ideas, with the votes
 *    per moment, so venues and communities can take one from the Collab board.
 *
 * "Invite" on ST2 is the normal share link (WhatsApp, Copy link) on the client:
 * nothing to store.
 */

type IsAdmin = (req: any) => Promise<boolean>;

export type StarterIdeaView = {
  id: string;
  title: string;
  description: string | null;
  city: string | null;
  photoUrl: string | null;
  published: boolean;
  isStarter: true;
  hostUserId: string | null;
  hostFirstName: string | null;
  chosenOptionId: string | null;
  dateOptions: IdeaDateOption[];
  /** In the order of dateOptions. */
  votes: Array<{ optionId: string; count: number }>;
  joinCount: number;
  starter: StarterMeta;
};

function signedInId(req: any): string | null {
  return req.user?.claims?.sub || req.user?.id || null;
}

function cityToday(city: string | null | undefined): string {
  return todayIn(liveCityByName(city)?.timeZone ?? "Europe/Madrid");
}

function partnerTypesFor(meta: StarterMeta): { seekingPartnerType: string; seekingPartnerTypes: string[] } {
  const needsPlace = !!meta.needs && !/^nothing$/i.test(meta.needs);
  return needsPlace
    ? { seekingPartnerType: "venue", seekingPartnerTypes: ["venue", "community"] }
    : { seekingPartnerType: "community", seekingPartnerTypes: ["community"] };
}

async function describeStarters(rows: any[]): Promise<StarterIdeaView[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const joins = await db
    .select({ ideaId: ideaJoins.collabIdeaId, picked: ideaJoins.pickedOptionIds })
    .from(ideaJoins)
    .where(inArray(ideaJoins.collabIdeaId, ids));
  const hostIds = Array.from(new Set(rows.map((row) => row.hostUserId).filter(Boolean)));
  const hosts = hostIds.length
    ? await db.select({ id: users.id, firstName: users.firstName }).from(users).where(inArray(users.id, hostIds))
    : [];
  const hostName = new Map(hosts.map((host) => [host.id, host.firstName ?? null]));

  return rows.map((row) => {
    const options = sanitiseDateOptions(row.dateOptions);
    const mine = joins.filter((join) => join.ideaId === row.id);
    const counts = new Map(options.map((option) => [option.id, 0]));
    for (const join of mine) {
      for (const id of sanitisePickedOptions(options, join.picked)) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return {
      id: row.id,
      title: row.title,
      description: row.description ?? null,
      city: row.city ?? null,
      photoUrl: row.photoUrl ?? null,
      published: row.status === "open",
      isStarter: true as const,
      hostUserId: row.hostUserId ?? null,
      hostFirstName: row.hostUserId ? hostName.get(row.hostUserId) ?? null : null,
      chosenOptionId: row.chosenOptionId ?? null,
      dateOptions: options,
      votes: options.map((option) => ({ optionId: option.id, count: counts.get(option.id) ?? 0 })),
      joinCount: mine.length,
      starter: starterMetaOf({ isStarter: true, typeDetails: row.typeDetails })!,
    };
  });
}

async function loadStarterRows(city: string | null, onlyOpen: boolean) {
  const rows = await db
    .select()
    .from(collabIdeas)
    .where(onlyOpen
      ? and(eq(collabIdeas.isStarter, true), eq(collabIdeas.status, "open"))
      : eq(collabIdeas.isStarter, true))
    .orderBy(asc(collabIdeas.city), asc(collabIdeas.createdAt));
  return rows.filter((row) => !city || inCity(row.city, city));
}

/** Moves every starter idea's moments forward. Returns how many changed. */
export async function rollStarterMoments(): Promise<number> {
  const rows = await db.select().from(collabIdeas).where(eq(collabIdeas.isStarter, true));
  let changed = 0;
  for (const row of rows) {
    const meta = starterMetaOf(row);
    if (!meta) continue;
    const next = rollMoments(sanitiseDateOptions(row.dateOptions), meta, cityToday(row.city));
    if (!next) continue;
    const chosenStillThere = next.some((option) => option.id === row.chosenOptionId);
    await db
      .update(collabIdeas)
      .set({ dateOptions: next, chosenOptionId: chosenStillThere ? row.chosenOptionId : null, updatedAt: new Date() })
      .where(eq(collabIdeas.id, row.id));
    changed += 1;
  }
  return changed;
}

function starterValues(input: ReturnType<typeof readStarterInput>, existing?: { typeDetails?: unknown; dateOptions?: unknown }) {
  // Moments as given (kept as they are when the edit does not touch them);
  // when none are given, made from the usual day and time.
  let options = sanitiseDateOptions(input.dateOptions === undefined && existing ? existing.dateOptions : input.dateOptions);
  if (options.length === 0 && input.meta.day != null) {
    options = upcomingMoments(input.meta.day, input.meta.time, cityToday(input.city));
  }
  if (options.length === 0 && existing) options = sanitiseDateOptions(existing.dateOptions);
  const typeDetails = { ...((existing?.typeDetails as Record<string, unknown>) ?? {}), starter: input.meta };
  return {
    title: input.title,
    description: input.description,
    photoUrl: input.photoUrl,
    city: input.city,
    status: input.published ? "open" : "closed",
    dateOptions: options,
    typeDetails: typeDetails as any,
    ...partnerTypesFor(input.meta),
  };
}

export function registerStarterIdeaRoutes(app: Express, deps: { checkIsAdmin: IsAdmin }) {
  const adminOnly = async (req: any, res: any): Promise<string | null> => {
    const userId = signedInId(req);
    if (!userId || !(await deps.checkIsAdmin(req))) {
      res.status(403).json({ message: "Admins only" });
      return null;
    }
    return userId;
  };

  // ── ST1: admin ────────────────────────────────────────────────────────
  app.get("/api/admin/starter-ideas", isAuthenticated, async (req: any, res) => {
    try {
      if (!(await adminOnly(req, res))) return;
      // Opening the list is also a moment to move the moments forward.
      await rollStarterMoments().catch((error) => console.error("Could not move starter moments forward:", error));
      const city = typeof req.query.city === "string" && req.query.city ? req.query.city : null;
      res.json(await describeStarters(await loadStarterRows(city, false)));
    } catch (error) {
      console.error("Error listing starter ideas:", error);
      res.status(500).json({ message: "Could not load the starter ideas" });
    }
  });

  app.post("/api/admin/starter-ideas", isAuthenticated, async (req: any, res) => {
    try {
      const adminId = await adminOnly(req, res);
      if (!adminId) return;
      let input;
      try {
        input = readStarterInput(req.body);
      } catch (error: any) {
        return res.status(400).json({ message: error.message });
      }
      const [created] = await db
        .insert(collabIdeas)
        .values({
          ...starterValues(input),
          posterId: adminId,
          posterRole: STARTER_POSTER_ROLE,
          isStarter: true,
          openToPeople: true,
          listed: false,
          hostUserId: null,
        })
        .returning();
      const [view] = await describeStarters([created]);
      res.status(201).json(view);
    } catch (error) {
      console.error("Error creating a starter idea:", error);
      res.status(500).json({ message: "Could not save the starter idea" });
    }
  });

  app.patch("/api/admin/starter-ideas/:id", isAuthenticated, async (req: any, res) => {
    try {
      if (!(await adminOnly(req, res))) return;
      const [existing] = await db
        .select()
        .from(collabIdeas)
        .where(and(eq(collabIdeas.id, req.params.id), eq(collabIdeas.isStarter, true)));
      if (!existing) return res.status(404).json({ message: "That starter idea is not there any more" });
      // Only switching it on or off: keep everything else.
      const body = req.body ?? {};
      if (Object.keys(body).length === 1 && typeof body.published === "boolean") {
        const [updated] = await db
          .update(collabIdeas)
          .set({ status: body.published ? "open" : "closed", updatedAt: new Date() })
          .where(eq(collabIdeas.id, existing.id))
          .returning();
        return res.json((await describeStarters([updated]))[0]);
      }
      let input;
      try {
        const meta = starterMetaOf(existing);
        input = readStarterInput({ ...meta, published: existing.status === "open", ...body }, existing.city);
      } catch (error: any) {
        return res.status(400).json({ message: error.message });
      }
      const values = starterValues(input, existing);
      const chosenStillThere = values.dateOptions.some((option) => option.id === existing.chosenOptionId);
      const [updated] = await db
        .update(collabIdeas)
        .set({ ...values, chosenOptionId: chosenStillThere ? existing.chosenOptionId : null, updatedAt: new Date() })
        .where(eq(collabIdeas.id, existing.id))
        .returning();
      res.json((await describeStarters([updated]))[0]);
    } catch (error) {
      console.error("Error editing a starter idea:", error);
      res.status(500).json({ message: "Could not save the starter idea" });
    }
  });

  app.delete("/api/admin/starter-ideas/:id", isAuthenticated, async (req: any, res) => {
    try {
      if (!(await adminOnly(req, res))) return;
      const where = and(eq(collabIdeas.id, req.params.id), eq(collabIdeas.isStarter, true));
      try {
        await db.delete(collabIdeas).where(where);
        res.json({ deleted: true });
      } catch (error) {
        // Something still points at it (a partner answered it): switch it off instead.
        console.warn("Starter idea is referenced, switching it off instead of deleting:", error);
        await db.update(collabIdeas).set({ status: "closed", updatedAt: new Date() }).where(where);
        res.json({ deleted: false, switchedOff: true });
      }
    } catch (error) {
      console.error("Error deleting a starter idea:", error);
      res.status(500).json({ message: "Could not delete the starter idea" });
    }
  });

  /** "Fill with the 10 starter ideas": one city, or every open city. Ideas already there are skipped. */
  app.post("/api/admin/starter-ideas/seed", isAuthenticated, async (req: any, res) => {
    try {
      const adminId = await adminOnly(req, res);
      if (!adminId) return;
      const wanted = String(req.body?.city ?? "").trim();
      const cities = !wanted || wanted === "all"
        ? LIVE_CITIES.map((city) => city.name)
        : [liveCityByName(wanted)?.name ?? wanted];
      const existing = await db
        .select({ title: collabIdeas.title, city: collabIdeas.city })
        .from(collabIdeas)
        .where(eq(collabIdeas.isStarter, true));
      const have = new Set(existing.map((row) => `${(row.city ?? "").toLowerCase()}|${row.title.toLowerCase()}`));
      let created = 0;
      for (const city of cities) {
        for (const seed of STARTER_SEEDS) {
          if (have.has(`${city.toLowerCase()}|${seed.title.toLowerCase()}`)) continue;
          const input = readStarterInput({ ...seed, city, published: true });
          await db.insert(collabIdeas).values({
            ...starterValues(input),
            posterId: adminId,
            posterRole: STARTER_POSTER_ROLE,
            isStarter: true,
            openToPeople: true,
            listed: false,
            hostUserId: null,
          });
          created += 1;
        }
      }
      res.json({ created, cities });
    } catch (error) {
      console.error("Error filling starter ideas:", error);
      res.status(500).json({ message: "Could not add the starter ideas" });
    }
  });

  app.post("/api/admin/starter-ideas/roll", isAuthenticated, async (req: any, res) => {
    try {
      if (!(await adminOnly(req, res))) return;
      res.json({ changed: await rollStarterMoments() });
    } catch (error) {
      console.error("Error moving starter moments:", error);
      res.status(500).json({ message: "Could not move the moments forward" });
    }
  });

  // ── ST3: starter ideas on the Collab board ───────────────────────────
  app.get("/api/starter-ideas", async (req: any, res) => {
    try {
      const city = typeof req.query.city === "string" && req.query.city ? req.query.city : null;
      res.json(await describeStarters(await loadStarterRows(city, true)));
    } catch (error) {
      console.error("Error listing starter ideas:", error);
      res.json([]);
    }
  });

  // ── ST2: take it as host ─────────────────────────────────────────────
  app.post("/api/ideas/:id/host", isAuthenticated, async (req: any, res) => {
    try {
      const userId = signedInId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });
      const [idea] = await db
        .select()
        .from(collabIdeas)
        .where(and(eq(collabIdeas.id, req.params.id), eq(collabIdeas.isStarter, true), eq(collabIdeas.status, "open")));
      if (!idea) return res.status(404).json({ message: "This starter idea is no longer open" });
      if (idea.hostUserId === userId) return res.json((await describeStarters([idea]))[0]);
      if (idea.hostUserId) return res.status(409).json({ message: "Someone already took this idea as host" });

      const options = sanitiseDateOptions(idea.dateOptions);
      const optionId = typeof req.body?.optionId === "string" && options.some((option) => option.id === req.body.optionId)
        ? req.body.optionId
        : null;
      // First come: only taken while nobody has it.
      const [updated] = await db
        .update(collabIdeas)
        .set({
          hostUserId: userId,
          ...(optionId ? { chosenOptionId: optionId } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(collabIdeas.id, idea.id), isNull(collabIdeas.hostUserId)))
        .returning();
      if (!updated) return res.status(409).json({ message: "Someone already took this idea as host" });
      res.json((await describeStarters([updated]))[0]);
    } catch (error) {
      console.error("Error taking a starter idea:", error);
      res.status(500).json({ message: "Could not save that. Try again." });
    }
  });

  /** Release: the host steps back, or an admin frees it. */
  app.delete("/api/ideas/:id/host", isAuthenticated, async (req: any, res) => {
    try {
      const userId = signedInId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });
      const [idea] = await db
        .select()
        .from(collabIdeas)
        .where(and(eq(collabIdeas.id, req.params.id), eq(collabIdeas.isStarter, true)));
      if (!idea) return res.status(404).json({ message: "That starter idea is not there any more" });
      if (idea.hostUserId !== userId && !(await deps.checkIsAdmin(req))) {
        return res.status(403).json({ message: "Only the host or an admin can release it" });
      }
      const [updated] = await db
        .update(collabIdeas)
        .set({ hostUserId: null, chosenOptionId: null, updatedAt: new Date() })
        .where(eq(collabIdeas.id, idea.id))
        .returning();
      res.json((await describeStarters([updated]))[0]);
    } catch (error) {
      console.error("Error releasing a starter idea:", error);
      res.status(500).json({ message: "Could not save that. Try again." });
    }
  });

  // The moments move forward by themselves: every six hours, and once soon after start.
  if (!process.env.VITEST && process.env.NODE_ENV !== "test") {
    const roll = () => rollStarterMoments().catch((error) => console.error("Could not move starter moments forward:", error));
    setTimeout(roll, 60_000).unref?.();
    setInterval(roll, 6 * 60 * 60 * 1000).unref?.();
  }
}
