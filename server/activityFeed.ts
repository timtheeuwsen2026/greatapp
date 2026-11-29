import type { Express } from "express";
import { eq, sql } from "drizzle-orm";
import { users } from "@shared/schema";
import { buildActivityFeed, type ActivityType, type RawActivity } from "@shared/activityFeed";
import { isAuthenticated } from "./supabaseAuth";

/**
 * The Activity feed (/community, board PL2) and the "Show me in the Activity
 * feed" setting. Wording and privacy rules: @shared/activityFeed.
 *
 * Every source below reads the table where the action already lives, so
 * there is nothing to log: booking, "I'm in" on an idea (idea_joins), posting
 * an idea, publishing an event, creating a community event, joining the
 * community or a group, a review, a check-in and a venue's public deal all
 * show up on their own. Each source is read on its own, so one failing (or a
 * table that doesn't exist yet) never empties the whole feed.
 */

type Database = typeof import("./db").db;
type RowReader = (query: string) => Promise<any[]>;

const WINDOW = "INTERVAL '30 days'";
const PER_SOURCE = 15;
const FEED_SIZE = 30;

/** The person columns every person row selects, for users aliased `u`. */
const PERSON_COLUMNS = `
  u.id AS user_id, u.first_name, u.last_name, u.email, u.test_account, u.hide_from_activity,
  pp.display_name, pp.profile_visibility,
  COALESCE(NULLIF(pp.avatar_url, ''), NULLIF(cp.profile_photo, ''), NULLIF(u.profile_image_url, '')) AS avatar_url`;

/** Joins behind PERSON_COLUMNS: one participant profile and one creator profile, if any. */
const PERSON_JOINS = `
  LEFT JOIN LATERAL (
    SELECT display_name, avatar_url, profile_visibility FROM participant_profiles
    WHERE user_id = u.id ORDER BY created_at DESC NULLS LAST LIMIT 1
  ) pp ON true
  LEFT JOIN LATERAL (
    SELECT profile_photo FROM creator_profiles WHERE user_id = u.id LIMIT 1
  ) cp ON true`;

/** Hidden and test accounts are left out in SQL too, so they don't use up a source's rows. */
const PERSON_ALLOWED = `COALESCE(u.hide_from_activity, false) = false AND COALESCE(u.test_account, false) = false`;

/** An event anyone may see: published, not hidden from public, not archived. */
const PUBLIC_EVENT = `e.status IN ('approved', 'published')
  AND COALESCE(e.hidden_from_public, false) = false
  AND e.archived_at IS NULL`;

/** A booking that stands: not cancelled, refunded, failed, disputed or a test payment. */
const LIVE_BOOKING = `b.status IN ('pending', 'deposit_authorized', 'deposit_paid', 'confirmed', 'fully_paid')
  AND b.cancelled_at IS NULL
  AND b.disputed_at IS NULL
  AND COALESCE(b.test_payment, false) = false`;

/**
 * A Collab Idea anyone may see: on the board (listed) or shown to people on
 * Events (open_to_people, which arrives with "I'm in" and is read through
 * to_jsonb so this works before that column exists), and not withdrawn or
 * expired. An idea sent only as direct invites is never shown.
 */
const PUBLIC_IDEA = `(ci.listed = true OR (to_jsonb(ci) ->> 'open_to_people') = 'true')
  AND COALESCE(ci.status, 'open') IN ('open', 'matched')
  AND (ci.expires_at IS NULL OR ci.expires_at > NOW())`;

export const ACTIVITY_SOURCES: Array<{ type: ActivityType; query: string }> = [
  {
    type: "booking",
    query: `
      SELECT b.id AS source_id, b.created_at, ${PERSON_COLUMNS},
        e.id AS subject_id, e.title AS subject, COALESCE(NULLIF(e.city, ''), e.location) AS location,
        (e.max_participants - e.current_participants) AS spots_left
      FROM bookings b
      JOIN experiences e ON e.id = b.experience_id
      JOIN users u ON u.id = b.user_id
      ${PERSON_JOINS}
      WHERE ${LIVE_BOOKING} AND ${PUBLIC_EVENT} AND ${PERSON_ALLOWED}
        AND b.created_at > NOW() - ${WINDOW}
      ORDER BY b.created_at DESC
      LIMIT ${PER_SOURCE}`,
  },
  {
    type: "check_in",
    query: `
      SELECT b.id AS source_id, b.attendance_marked_at AS created_at, ${PERSON_COLUMNS},
        e.id AS subject_id, e.title AS subject, COALESCE(NULLIF(e.city, ''), e.location) AS location
      FROM bookings b
      JOIN experiences e ON e.id = b.experience_id
      JOIN users u ON u.id = b.user_id
      ${PERSON_JOINS}
      WHERE b.attendance_status = 'attended' AND b.attendance_marked_at IS NOT NULL
        AND ${LIVE_BOOKING} AND ${PUBLIC_EVENT} AND ${PERSON_ALLOWED}
        AND b.attendance_marked_at > NOW() - ${WINDOW}
      ORDER BY b.attendance_marked_at DESC
      LIMIT ${PER_SOURCE}`,
  },
  {
    type: "event_published",
    query: `
      SELECT e.id AS source_id, COALESCE(e.reviewed_at, e.created_at) AS created_at, ${PERSON_COLUMNS},
        e.id AS subject_id, e.title AS subject, COALESCE(NULLIF(e.city, ''), e.location) AS location
      FROM experiences e
      JOIN users u ON u.id = e.creator_id
      ${PERSON_JOINS}
      WHERE ${PUBLIC_EVENT} AND ${PERSON_ALLOWED}
        AND COALESCE(e.reviewed_at, e.created_at) > NOW() - ${WINDOW}
      ORDER BY COALESCE(e.reviewed_at, e.created_at) DESC
      LIMIT ${PER_SOURCE}`,
  },
  {
    type: "event_confirmed",
    query: `
      SELECT e.id AS source_id, e.updated_at AS created_at,
        e.id AS subject_id, e.title AS subject, COALESCE(NULLIF(e.city, ''), e.location) AS location
      FROM experiences e
      WHERE e.mvg_status = 'met' AND ${PUBLIC_EVENT}
        AND e.updated_at > NOW() - ${WINDOW}
      ORDER BY e.updated_at DESC
      LIMIT 5`,
  },
  {
    type: "review",
    query: `
      SELECT r.id AS source_id, r.created_at, ${PERSON_COLUMNS},
        e.id AS subject_id, e.title AS subject, COALESCE(NULLIF(e.city, ''), e.location) AS location
      FROM reviews r
      JOIN experiences e ON e.id = r.experience_id
      JOIN users u ON u.id = r.user_id
      ${PERSON_JOINS}
      WHERE ${PUBLIC_EVENT} AND ${PERSON_ALLOWED}
        AND r.created_at > NOW() - ${WINDOW}
      ORDER BY r.created_at DESC
      LIMIT ${PER_SOURCE}`,
  },
  {
    type: "idea_posted",
    query: `
      SELECT ci.id AS source_id, ci.created_at, ${PERSON_COLUMNS},
        ci.id AS subject_id, ci.title AS subject, COALESCE(NULLIF(ci.city, ''), ci.region) AS location
      FROM collab_ideas ci
      JOIN users u ON u.id = ci.poster_id
      ${PERSON_JOINS}
      WHERE ${PUBLIC_IDEA} AND ${PERSON_ALLOWED}
        AND ci.created_at > NOW() - ${WINDOW}
      ORDER BY ci.created_at DESC
      LIMIT ${PER_SOURCE}`,
  },
  {
    // "I'm in" on an idea. The idea_joins table comes with that feature; until
    // it exists this source is skipped (see loadActivityRows).
    type: "idea_join",
    query: `
      SELECT (ij.collab_idea_id || ':' || ij.user_id) AS source_id, ij.created_at, ${PERSON_COLUMNS},
        ci.id AS subject_id, ci.title AS subject, COALESCE(NULLIF(ci.city, ''), ci.region) AS location
      FROM idea_joins ij
      JOIN collab_ideas ci ON ci.id = ij.collab_idea_id
      JOIN users u ON u.id = ij.user_id
      ${PERSON_JOINS}
      WHERE ${PUBLIC_IDEA} AND ${PERSON_ALLOWED}
        AND ij.created_at > NOW() - ${WINDOW}
      ORDER BY ij.created_at DESC
      LIMIT ${PER_SOURCE}`,
  },
  {
    type: "community_event",
    query: `
      SELECT ce.id AS source_id, ce.created_at, ${PERSON_COLUMNS},
        ce.id AS subject_id, ce.title AS subject, ce.location AS location
      FROM community_events ce
      JOIN users u ON u.id = ce.organizer
      ${PERSON_JOINS}
      WHERE ${PERSON_ALLOWED}
        AND ce.created_at > NOW() - ${WINDOW}
      ORDER BY ce.created_at DESC
      LIMIT ${PER_SOURCE}`,
  },
  {
    // Joining the community = making a participant profile ("Join the Community").
    type: "member_joined",
    query: `
      SELECT p.id AS source_id, p.created_at,
        u.id AS user_id, u.first_name, u.last_name, u.email, u.test_account, u.hide_from_activity,
        p.display_name, p.profile_visibility,
        COALESCE(NULLIF(p.avatar_url, ''), NULLIF(u.profile_image_url, '')) AS avatar_url,
        p.location AS location
      FROM participant_profiles p
      JOIN users u ON u.id = p.user_id
      WHERE ${PERSON_ALLOWED}
        AND p.created_at > NOW() - ${WINDOW}
      ORDER BY p.created_at DESC
      LIMIT ${PER_SOURCE}`,
  },
  {
    type: "group_joined",
    query: `
      SELECT gm.id AS source_id, gm.joined_at AS created_at, ${PERSON_COLUMNS},
        g.id AS subject_id, g.name AS subject
      FROM community_group_members gm
      JOIN community_groups g ON g.id = gm.group_id
      JOIN users u ON u.id = gm.user_id
      ${PERSON_JOINS}
      WHERE COALESCE(g.is_private, false) = false AND ${PERSON_ALLOWED}
        AND gm.joined_at > NOW() - ${WINDOW}
      ORDER BY gm.joined_at DESC
      LIMIT ${PER_SOURCE}`,
  },
  {
    // A venue's flash deal is public on the deals board already; shown by the
    // venue's name, never the person who posted it.
    type: "venue_deal",
    query: `
      SELECT d.id AS source_id, d.created_at, d.headline AS subject, d.id AS subject_id,
        v.name AS actor_name, v.cover_image_url AS avatar_url, v.city AS location,
        u.test_account, u.hide_from_activity
      FROM venue_flash_deals d
      JOIN venues v ON v.id = d.venue_id
      JOIN users u ON u.id = d.created_by
      WHERE d.status = 'active' AND d.end_date >= NOW() AND v.approved = true
        AND ${PERSON_ALLOWED}
        AND d.created_at > NOW() - ${WINDOW}
      ORDER BY d.created_at DESC
      LIMIT ${PER_SOURCE}`,
  },
];

function toRaw(type: ActivityType, row: any): RawActivity {
  const spots = row.spots_left;
  return {
    type,
    sourceId: String(row.source_id),
    createdAt: row.created_at,
    userId: row.user_id ?? null,
    firstName: row.first_name ?? null,
    lastName: row.last_name ?? null,
    displayName: row.display_name ?? null,
    email: row.email ?? null,
    avatarUrl: row.avatar_url ?? null,
    testAccount: row.test_account ?? null,
    hideFromActivity: row.hide_from_activity ?? null,
    profileVisibility: row.profile_visibility ?? null,
    subject: row.subject ?? null,
    subjectId: row.subject_id ?? null,
    location: row.location ?? null,
    actorName: row.actor_name ?? null,
    spotsLeft: spots === null || spots === undefined ? null : Number(spots),
  };
}

/** Read every source; a failing source is logged and skipped. */
export async function loadActivityRows(read: RowReader): Promise<RawActivity[]> {
  let ideaJoinsExist = false;
  try {
    const [row] = await read(`SELECT to_regclass('public.idea_joins') IS NOT NULL AS present`);
    ideaJoinsExist = row?.present === true;
  } catch {
    ideaJoinsExist = false;
  }

  const rows: RawActivity[] = [];
  // One after the other: the pool is small and this endpoint is public.
  for (const source of ACTIVITY_SOURCES) {
    if (source.type === "idea_join" && !ideaJoinsExist) continue;
    try {
      for (const row of await read(source.query)) rows.push(toRaw(source.type, row));
    } catch (error) {
      console.error(`[activity feed] ${source.type} rows could not be read:`, (error as any)?.message ?? error);
    }
  }
  return rows;
}

const STATS_QUERY = `
  SELECT
    (SELECT COUNT(DISTINCT b.user_id)
     FROM bookings b
     WHERE b.status IN ('pending', 'confirmed', 'deposit_authorized')) AS total_travelers,
    (SELECT COUNT(*)
     FROM experiences e
     WHERE e.mvg_status = 'met' AND e.status = 'approved') AS confirmed_trips,
    (SELECT COUNT(DISTINCT pp.location)
     FROM participant_profiles pp
     WHERE pp.location IS NOT NULL AND pp.location != '') AS total_countries`;

// The feed is the same for everyone, so it is kept for a few seconds rather
// than read again for every visitor's 30-second refresh.
const CACHE_MS = 20_000;
let cached: { at: number; body: unknown } | null = null;

export function clearActivityFeedCache() {
  cached = null;
}

export function registerActivityFeedRoutes(app: Express, db: Database) {
  const read: RowReader = async (query) => ((await db.execute(sql.raw(query))) as any).rows ?? [];

  app.get("/api/community/activity", async (_req, res) => {
    try {
      if (cached && Date.now() - cached.at < CACHE_MS) return res.json(cached.body);

      const feed = buildActivityFeed(await loadActivityRows(read), FEED_SIZE);
      const statsRow = (await read(STATS_QUERY))[0] || {};
      const body = {
        feed,
        stats: {
          // The platform hosts events, not trips; the SQL aliases are old names.
          totalParticipants: parseInt(statsRow.total_travelers || "0", 10),
          confirmedEvents: parseInt(statsRow.confirmed_trips || "0", 10),
          totalCountries: parseInt(statsRow.total_countries || "0", 10),
        },
      };
      cached = { at: Date.now(), body };
      res.json(body);
    } catch (error) {
      console.error("Error fetching community activity:", error);
      res.status(500).json({ message: "Failed to fetch community activity" });
    }
  });

  // Older accounts can have a DB id that differs from the Supabase id;
  // /api/auth/user matches those by email, so do the same here.
  async function ownUserId(req: any): Promise<string | null> {
    const sub = req.user?.claims?.sub;
    if (sub) {
      const [byId] = await db.select({ id: users.id }).from(users).where(eq(users.id, sub)).limit(1);
      if (byId) return byId.id;
    }
    const email = typeof req.user?.email === "string" ? req.user.email.trim().toLowerCase() : "";
    if (!email) return null;
    const [byEmail] = await db.select({ id: users.id }).from(users)
      .where(sql`lower(${users.email}) = ${email}`).limit(1);
    return byEmail?.id ?? null;
  }

  // "Show me in the Activity feed" (default on).
  app.get("/api/me/activity-visibility", isAuthenticated, async (req: any, res) => {
    try {
      res.set("Cache-Control", "private, no-store, max-age=0");
      const id = await ownUserId(req);
      if (!id) return res.json({ showInActivity: true });
      const [row] = await db.select({ hidden: users.hideFromActivity }).from(users).where(eq(users.id, id)).limit(1);
      res.json({ showInActivity: row?.hidden !== true });
    } catch (error) {
      console.error("Error reading activity visibility:", error);
      res.status(500).json({ message: "Could not read your Activity setting" });
    }
  });

  app.put("/api/me/activity-visibility", isAuthenticated, async (req: any, res) => {
    try {
      if (typeof req.body?.showInActivity !== "boolean") {
        return res.status(400).json({ message: "showInActivity must be true or false" });
      }
      const id = await ownUserId(req);
      if (!id) return res.status(404).json({ message: "Account not found" });
      const showInActivity: boolean = req.body.showInActivity;
      await db.update(users).set({ hideFromActivity: !showInActivity, updatedAt: new Date() }).where(eq(users.id, id));
      clearActivityFeedCache();
      res.json({ showInActivity });
    } catch (error) {
      console.error("Error saving activity visibility:", error);
      res.status(500).json({ message: "Could not save your Activity setting" });
    }
  });
}
