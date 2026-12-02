import type { Express } from "express";
import { eq, or, sql } from "drizzle-orm";
import { db } from "./db";
import { users } from "@shared/schema";

/**
 * Suspend user (Tim, 2 Dec: admin Reports > Suspend user, App Store
 * guideline 1.2). A suspended account can still sign in, but every signed-in
 * request is refused with a clear message until an admin lifts it.
 */

export const SUSPENDED_MESSAGE = "Your account is suspended. Write to hello@greatexperiences.ai if you think this is a mistake.";

const CACHE_MS = 30_000;
const cache = new Map<string, { suspended: boolean; at: number }>();

/** True when the signed-in account (by id, or by email for older accounts) is suspended. */
export async function isSuspended(userId: string | null | undefined, email?: string | null): Promise<boolean> {
  if (!userId) return false;
  const key = `${userId}|${email ?? ""}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.suspended;
  try {
    const rows = await db
      .select({ suspendedAt: users.suspendedAt })
      .from(users)
      .where(email ? or(eq(users.id, userId), sql`lower(${users.email}) = lower(${email})`) : eq(users.id, userId))
      .limit(2);
    const suspended = rows.some((row) => !!row.suspendedAt);
    cache.set(key, { suspended, at: Date.now() });
    return suspended;
  } catch {
    // The check must never lock everyone out: a failed lookup lets the request through.
    return false;
  }
}

export function forgetSuspensionCache() {
  cache.clear();
}

export function registerSuspensionRoutes(app: Express, deps: { isAuthenticated: any; isAdmin: (req: any) => Promise<boolean> }) {
  // Suspend or lift: { suspended: boolean, reason?: string }.
  app.post("/api/admin/users/:id/suspend", deps.isAuthenticated, async (req: any, res) => {
    try {
      if (!(await deps.isAdmin(req))) return res.status(403).json({ message: "Admin access required" });
      const suspended = req.body?.suspended !== false;
      if (suspended && (req.user?.claims?.sub === req.params.id || req.user?.id === req.params.id)) {
        return res.status(400).json({ message: "You can't suspend your own account" });
      }
      const reason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 300) || null : null;
      const [row] = await db
        .update(users)
        .set({ suspendedAt: suspended ? new Date() : null, suspendedReason: suspended ? reason : null })
        .where(eq(users.id, req.params.id))
        .returning({ id: users.id, suspendedAt: users.suspendedAt });
      if (!row) return res.status(404).json({ message: "Member not found" });
      forgetSuspensionCache();
      res.json({ id: row.id, suspended: !!row.suspendedAt, suspendedAt: row.suspendedAt });
    } catch (error) {
      console.error("[suspend] Error:", error);
      res.status(500).json({ message: "Could not change the suspension" });
    }
  });
}
