import type { Express } from "express";
import { and, asc, eq, gte } from "drizzle-orm";
import { z } from "zod";
import { db } from "./db";
import { savedSlots, venueOpenSlots, venues } from "@shared/schema";
import { slotDatesBetween, slotIsExpired } from "@shared/venueOpenSlots";
import { isAuthenticated } from "./supabaseAuth";
import { bookedBySlot, cityNow } from "./slotBookings";
import { slotDateExceptions } from "./slotDates";

/**
 * Saved slots (Tim, 11 Dec): a slot time someone keeps for later, from Swipe
 * or the venue page. Plan lists them under "Saved" with Book and Remove.
 *
 *   POST   /api/saved-slots      { slotId, day, start? }  saves it (saving twice is fine)
 *   GET    /api/saved-slots      [{ id, slotId, day, start, slot }] from today on
 *   DELETE /api/saved-slots/:id
 *
 * `slot` carries its venue's name and page and the `booked` map, so a row can
 * show spots left and the minimum. `slot` is the slot as it is on that day
 * (a changed date's own time, spots and price, point 122.2). `slot.open` is
 * false when it can no longer be booked (withdrawn, expired, the venue not
 * approved, the date cancelled or no longer a date of the slot).
 */

const saveSchema = z.object({
  slotId: z.string().min(1).max(100),
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a day"),
  start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional().nullable(),
});

function signedInId(req: any): string | null {
  return req.user?.claims?.sub || req.user?.id || null;
}

/** A saved row as the API sends it: start null for a whole day. */
export function savedSlotOut(row: { id: string; slotId: string; day: string; startTime: string }, slot: any) {
  return { id: row.id, slotId: row.slotId, day: String(row.day).slice(0, 10), start: row.startTime || null, slot };
}

async function savedFor(userId: string) {
  const rows = await db
    .select({
      saved: savedSlots,
      slot: venueOpenSlots,
      venueName: venues.name,
      venueSlug: venues.slug,
      venueCity: venues.city,
      venueCover: venues.coverImageUrl,
      approved: venues.approved,
    })
    .from(savedSlots)
    .innerJoin(venueOpenSlots, eq(savedSlots.slotId, venueOpenSlots.id))
    .innerJoin(venues, eq(venueOpenSlots.venueId, venues.id))
    .where(and(eq(savedSlots.userId, userId), gte(savedSlots.day, cityNow().day)))
    .orderBy(asc(savedSlots.day), asc(savedSlots.startTime))
    .limit(200);
  const today = cityNow().day;
  const slotIds = Array.from(new Set(rows.map((row) => row.slot.id)));
  const [booked, exceptions] = await Promise.all([bookedBySlot(slotIds, today), slotDateExceptions(slotIds, today)]);
  return rows.map(({ saved, slot, approved, ...venue }) => {
    const day = String(saved.day).slice(0, 10);
    const dateExceptions = exceptions.get(slot.id) ?? [];
    // The one date helper: cancelled dates and the rolling window of a no-end series.
    const [date] = slotDatesBetween({ ...slot, dateExceptions }, day, day, { today });
    return savedSlotOut(saved, {
      ...(date?.slot ?? slot),
      ...venue,
      dateExceptions,
      booked: booked.get(slot.id) ?? {},
      open: slot.status === "published" && !!approved && !slotIsExpired(slot) && !!date,
    });
  });
}

export function registerSavedSlotRoutes(app: Express) {
  app.get("/api/saved-slots", isAuthenticated, async (req: any, res) => {
    try {
      const userId = signedInId(req);
      if (!userId) return res.status(401).json({ message: "Unauthorized" });
      res.json(await savedFor(userId));
    } catch (error) {
      console.error("Error loading saved slots:", error);
      res.status(500).json({ message: "Failed to load your saved slots" });
    }
  });

  app.post("/api/saved-slots", isAuthenticated, async (req: any, res) => {
    try {
      const userId = signedInId(req);
      if (!userId) return res.status(401).json({ message: "Log in to save" });
      const parsed = saveSchema.safeParse(req.body ?? {});
      if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message || "Check what to save" });
      const input = parsed.data;
      const [slot] = await db.select({ id: venueOpenSlots.id }).from(venueOpenSlots).where(eq(venueOpenSlots.id, input.slotId)).limit(1);
      if (!slot) return res.status(404).json({ message: "This slot is no longer open" });
      const startTime = input.start || "";
      await db.insert(savedSlots).values({ userId, slotId: input.slotId, day: input.day, startTime }).onConflictDoNothing();
      const [row] = await db
        .select()
        .from(savedSlots)
        .where(and(
          eq(savedSlots.userId, userId),
          eq(savedSlots.slotId, input.slotId),
          eq(savedSlots.day, input.day),
          eq(savedSlots.startTime, startTime),
        ))
        .limit(1);
      res.status(201).json(savedSlotOut(row, null));
    } catch (error) {
      console.error("Error saving a slot:", error);
      res.status(500).json({ message: "Failed to save that slot" });
    }
  });

  app.delete("/api/saved-slots/:id", isAuthenticated, async (req: any, res) => {
    try {
      const userId = signedInId(req);
      if (!userId) return res.status(401).json({ message: "Unauthorized" });
      const [removed] = await db
        .delete(savedSlots)
        .where(and(eq(savedSlots.id, req.params.id), eq(savedSlots.userId, userId)))
        .returning({ id: savedSlots.id });
      if (!removed) return res.status(404).json({ message: "Not in your saved slots" });
      res.json({ id: removed.id, removed: true });
    } catch (error) {
      console.error("Error removing a saved slot:", error);
      res.status(500).json({ message: "Failed to remove that slot" });
    }
  });
}
