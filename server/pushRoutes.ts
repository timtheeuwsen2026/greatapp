import type { Express } from "express";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { participantProfiles, pushTokens, users } from "@shared/schema";
import { LIVE_CITIES } from "@shared/cities";
import { db } from "./db";
import { storage } from "./storage";
import { isAuthenticated } from "./supabaseAuth";
import { readServiceAccount, sendToTokens, sendToTopic, type PushMessage } from "./push";

/**
 * Personal notifications for the iOS and Android apps.
 *
 *   POST /api/push/token          the signed-in member's phone hands in its token
 *   POST /api/push/token/forget   that phone signed out (no session needed: only
 *                                 the phone itself knows its token)
 *   GET  /api/admin/push/options  cities and interests to pick from, and whether
 *                                 the server is set up to send
 *   GET  /api/admin/push/audience how many members and phones a choice reaches
 *   POST /api/admin/push/send     send to one member, a city, an interest, or
 *                                 everyone with the app
 *
 * sendPushToMember() is for server events (a booking, a reply) later on.
 */

export const pushAudienceSchema = z.discriminatedUnion("audience", [
  z.object({ audience: z.literal("member"), email: z.string().trim().toLowerCase().email() }),
  z.object({ audience: z.literal("city"), city: z.string().trim().min(1).max(80) }),
  z.object({ audience: z.literal("interest"), interest: z.string().trim().min(1).max(80) }),
  z.object({ audience: z.literal("everyone") }),
]);
export type PushAudience = z.infer<typeof pushAudienceSchema>;

export const pushContentSchema = z.object({
  title: z.string().trim().min(1, "Add a title").max(65, "Keep the title under 65 characters"),
  body: z.string().trim().min(1, "Add a message").max(240, "Keep the message under 240 characters"),
  link: z
    .string()
    .trim()
    .max(500)
    .refine((v) => v === "" || /^\/(?!\/)/.test(v), "The link must be a page on this site, starting with /")
    .optional(),
});

export const tokenSchema = z.object({
  token: z.string().trim().min(20).max(4096),
  platform: z.enum(["ios", "android"]),
});

/** The phones an audience reaches, with the members they belong to. */
export async function audienceDevices(audience: PushAudience): Promise<{ members: number; tokens: string[] }> {
  const base = db.select({ userId: pushTokens.userId, token: pushTokens.token }).from(pushTokens);
  let rows: Array<{ userId: string; token: string }>;
  switch (audience.audience) {
    case "member":
      rows = await base
        .innerJoin(users, eq(users.id, pushTokens.userId))
        .where(sql`lower(${users.email}) = ${audience.email}`);
      break;
    case "city":
      rows = await base
        .innerJoin(users, eq(users.id, pushTokens.userId))
        .where(sql`lower(${users.preferredCity}) = lower(${audience.city})`);
      break;
    case "interest":
      rows = await base
        .innerJoin(participantProfiles, eq(participantProfiles.userId, pushTokens.userId))
        .where(
          sql`exists (select 1 from unnest(${participantProfiles.interests}) as i where lower(i) = lower(${audience.interest}))`,
        );
      break;
    case "everyone":
      rows = await base;
      break;
  }
  return { members: new Set(rows.map((r) => r.userId)).size, tokens: Array.from(new Set(rows.map((r) => r.token))) };
}

async function removeTokens(tokens: string[]) {
  for (const token of tokens) {
    await db.delete(pushTokens).where(eq(pushTokens.token, token));
  }
}

/** Sends to every phone a member is signed in on. Quietly does nothing when push isn't set up. */
export async function sendPushToMember(userId: string, msg: PushMessage) {
  const account = readServiceAccount();
  if (!account) return { sent: 0, failed: 0, removed: 0 };
  const rows = await db.select({ token: pushTokens.token }).from(pushTokens).where(eq(pushTokens.userId, userId));
  const report = await sendToTokens(rows.map((r) => r.token), msg, { account });
  await removeTokens(report.goneTokens);
  return { sent: report.sent, failed: report.failed, removed: report.goneTokens.length };
}

async function memberFor(req: any) {
  const authUserId: string = req.user.claims.sub;
  const email = typeof req.user?.claims?.email === "string" ? req.user.claims.email.trim().toLowerCase() : "";
  return (await storage.getUser(authUserId)) ?? (email ? await storage.getUserByEmail(email) : undefined);
}

export function registerPushRoutes(app: Express, deps: { isAdmin: (req: any) => Promise<boolean> }) {
  app.post("/api/push/token", isAuthenticated, async (req: any, res) => {
    const parsed = tokenSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Invalid push token" });
    try {
      const member = await memberFor(req);
      if (!member) return res.status(404).json({ message: "No profile for this account yet" });
      await db
        .insert(pushTokens)
        .values({ token: parsed.data.token, platform: parsed.data.platform, userId: member.id })
        .onConflictDoUpdate({
          target: pushTokens.token,
          set: { userId: member.id, platform: parsed.data.platform, updatedAt: new Date() },
        });
      res.json({ ok: true });
    } catch (error) {
      console.error("[push] saving token failed", error);
      res.status(500).json({ message: "Could not save the push token" });
    }
  });

  app.post("/api/push/token/forget", async (req, res) => {
    const token = typeof req.body?.token === "string" ? req.body.token.trim() : "";
    if (!token) return res.status(400).json({ message: "Missing token" });
    try {
      await db.delete(pushTokens).where(eq(pushTokens.token, token));
      res.json({ ok: true });
    } catch (error) {
      console.error("[push] forgetting token failed", error);
      res.status(500).json({ message: "Could not remove the push token" });
    }
  });

  const admin = async (req: any, res: any, next: any) => {
    if (!(await deps.isAdmin(req))) return res.status(403).json({ message: "Admins only" });
    next();
  };

  app.get("/api/admin/push/options", isAuthenticated, admin, async (_req, res) => {
    try {
      const cityRows = await db
        .selectDistinct({ city: users.preferredCity })
        .from(pushTokens)
        .innerJoin(users, eq(users.id, pushTokens.userId))
        .where(sql`${users.preferredCity} is not null and ${users.preferredCity} <> ''`);
      const interestRows = await db.execute(
        sql`select distinct i as interest from push_tokens t join participant_profiles p on p.user_id = t.user_id, unnest(p.interests) as i order by 1`,
      );
      const [{ devices }] = await db.select({ devices: sql<number>`count(*)::int` }).from(pushTokens);
      const cities = Array.from(
        new Set([...LIVE_CITIES.map((c) => c.name), ...cityRows.map((r) => r.city!).filter(Boolean)]),
      ).sort((a, b) => a.localeCompare(b));
      const interests = ((interestRows as any).rows ?? interestRows).map((r: any) => String(r.interest)).filter(Boolean);
      res.json({ configured: readServiceAccount() !== null, devices, cities, interests });
    } catch (error) {
      console.error("[push] options failed", error);
      res.status(500).json({ message: "Could not load the options" });
    }
  });

  app.get("/api/admin/push/audience", isAuthenticated, admin, async (req, res) => {
    const parsed = pushAudienceSchema.safeParse(req.query);
    if (!parsed.success) return res.status(400).json({ message: "Choose who gets it" });
    try {
      const { members, tokens } = await audienceDevices(parsed.data);
      res.json({ members, devices: tokens.length });
    } catch (error) {
      console.error("[push] audience failed", error);
      res.status(500).json({ message: "Could not count the audience" });
    }
  });

  app.post("/api/admin/push/send", isAuthenticated, admin, async (req: any, res) => {
    const audience = pushAudienceSchema.safeParse(req.body);
    const content = pushContentSchema.safeParse(req.body);
    if (!audience.success) return res.status(400).json({ message: "Choose who gets it" });
    if (!content.success) return res.status(400).json({ message: content.error.issues[0]?.message ?? "Check the message" });

    const account = readServiceAccount();
    if (!account) {
      return res.status(503).json({
        message: "Notifications aren't set up on the server yet: FIREBASE_SERVICE_ACCOUNT is missing.",
      });
    }
    const msg: PushMessage = { title: content.data.title, body: content.data.body, link: content.data.link || undefined };
    try {
      if (audience.data.audience === "everyone") {
        const ok = await sendToTopic("all", msg, { account });
        if (!ok) return res.status(502).json({ message: "Firebase did not accept the notification" });
        console.log(`[push] admin ${req.user?.claims?.email} sent to everyone: ${msg.title}`);
        return res.json({ audience: "everyone", sent: "everyone" });
      }
      const { members, tokens } = await audienceDevices(audience.data);
      const report = await sendToTokens(tokens, msg, { account });
      await removeTokens(report.goneTokens);
      console.log(
        `[push] admin ${req.user?.claims?.email} sent to ${audience.data.audience}: ${report.sent} sent, ${report.failed} failed, ${report.goneTokens.length} removed`,
      );
      res.json({
        audience: audience.data.audience,
        members,
        devices: tokens.length,
        sent: report.sent,
        failed: report.failed,
        removed: report.goneTokens.length,
      });
    } catch (error) {
      console.error("[push] send failed", error);
      res.status(500).json({ message: "Sending failed. Check the server's Firebase settings." });
    }
  });
}
