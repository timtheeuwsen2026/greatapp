import type { Express } from "express";
import { desc, eq, ilike, or, sql } from "drizzle-orm";
import { creatorProfiles, experiences, promoterProfiles, users } from "@shared/schema";
import { db } from "./db";

/**
 * Admin: remove a community or an affiliate (Tim, 10 Dec: test profiles such
 * as "Test", "Demo" and "Zultan" stayed on the public Communities list and the
 * admin had no way to take them off).
 *
 * Removing takes the profile off: the community card and page, or the
 * affiliate profile and its referral code. The account itself, its events,
 * bookings and earnings stay, so no money record breaks. To remove an account
 * fully, its owner deletes it in Settings.
 */

export type AdminProfileKind = "community" | "affiliate";

function kindFrom(value: unknown): AdminProfileKind | null {
  return value === "community" || value === "affiliate" ? value : null;
}

export function registerAdminProfileRoutes(app: Express, deps: { isAuthenticated: any; isAdmin: (req: any) => Promise<boolean> }) {
  // Every community or affiliate profile, newest first, with its account and
  // how many events the account has made.
  app.get("/api/admin/profiles", deps.isAuthenticated, async (req: any, res) => {
    try {
      if (!(await deps.isAdmin(req))) return res.status(403).json({ message: "Admin access required" });
      const kind = kindFrom(req.query.kind) ?? "community";
      const search = String(req.query.search || "").trim();
      const table = kind === "community" ? creatorProfiles : promoterProfiles;
      const words = search ? `%${search}%` : null;
      const rows = await db
        .select({
          userId: table.userId,
          displayName: table.displayName,
          city: table.city,
          completed: table.completed,
          createdAt: table.createdAt,
          email: users.email,
          firstName: users.firstName,
          lastName: users.lastName,
          testAccount: users.testAccount,
          promoterCode: users.promoterCode,
          events: sql<number>`(select count(*)::int from ${experiences} where ${experiences.creatorId} = ${table.userId})`,
        })
        .from(table)
        .leftJoin(users, eq(users.id, table.userId))
        .where(words
          ? or(ilike(table.displayName, words), ilike(users.email, words), ilike(users.firstName, words), ilike(users.lastName, words))
          : undefined)
        .orderBy(desc(table.createdAt))
        .limit(300);
      res.json(rows.map((row) => ({ ...row, kind, events: Number(row.events) || 0 })));
    } catch (error) {
      console.error("Error loading admin profiles:", error);
      res.status(500).json({ message: "Failed to load profiles" });
    }
  });

  app.delete("/api/admin/profiles/:kind/:userId", deps.isAuthenticated, async (req: any, res) => {
    try {
      if (!(await deps.isAdmin(req))) return res.status(403).json({ message: "Admin access required" });
      const kind = kindFrom(req.params.kind);
      if (!kind) return res.status(400).json({ message: "Choose community or affiliate" });
      const userId = String(req.params.userId);
      if (kind === "community") {
        const removed = await db.delete(creatorProfiles).where(eq(creatorProfiles.userId, userId)).returning({ id: creatorProfiles.id });
        if (!removed.length) return res.status(404).json({ message: "Community not found" });
        return res.json({ message: "Community removed. The account, its events and bookings stay." });
      }
      const [user] = await db.select({ role: users.role, promoterCode: users.promoterCode }).from(users).where(eq(users.id, userId)).limit(1);
      const removed = await db.delete(promoterProfiles).where(eq(promoterProfiles.userId, userId)).returning({ id: promoterProfiles.id });
      if (!removed.length && !user?.promoterCode && user?.role !== "promoter") {
        return res.status(404).json({ message: "Affiliate not found" });
      }
      // The referral code goes too, so no new booking is credited to it. An
      // account that was only an affiliate becomes a participant.
      await db
        .update(users)
        .set({ promoterCode: null, ...(user?.role === "promoter" ? { role: "participant" } : {}), updatedAt: new Date() } as any)
        .where(eq(users.id, userId));
      res.json({ message: "Affiliate removed. Earlier bookings and earnings stay on record." });
    } catch (error) {
      console.error("Error removing profile:", error);
      res.status(500).json({ message: "Failed to remove that profile" });
    }
  });
}
