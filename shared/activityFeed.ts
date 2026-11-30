/**
 * The Activity feed on /community (board PL2, Tim 29 Nov).
 *
 * The feed is computed, not logged: every row comes straight from the table
 * where the action already lives (bookings, experiences, collab_ideas,
 * idea_joins, ...). So nothing has to remember to "log" an action, and an
 * action that is undone (a cancelled booking, a withdrawn idea, an event
 * hidden from public) drops out of the feed by itself.
 *
 * This file is the pure half: what a row says and who may be shown. The SQL
 * that reads the rows lives in server/activityFeed.ts.
 *
 * Privacy: a person is shown with their first name and photo only, never a
 * last name or email, and not at all when they switched "Show me in the
 * Activity feed" off (users.hide_from_activity), made their profile private,
 * use a test account or deleted their account.
 */

export const ACTIVITY_TYPES = [
  "booking",          // Anna joined Sunset run
  "low_spots",        // Only 2 spots left in Sunset run
  "event_confirmed",  // Sunset run is confirmed (minimum group reached)
  "event_published",  // Anna created Sunset run
  "community_event",  // Anna created a community event: Beach clean-up
  "idea_posted",      // Anna posted an idea: Sunset run and swim
  "idea_join",        // Anna is in for Sunset run and swim
  "member_joined",    // Anna joined the community
  "group_joined",     // Anna joined the Run Club group
  "review",           // Anna reviewed Sunset run
  "check_in",         // Anna checked in at Sunset run
  "venue_deal",       // Casa Azul posted a new deal: Late August dates
] as const;

export type ActivityType = (typeof ACTIVITY_TYPES)[number];

/** One row as read from the database, before privacy and wording. */
export interface RawActivity {
  type: ActivityType;
  /** Unique within its type (a booking id, an idea id, ...). */
  sourceId: string;
  createdAt: Date | string;

  // The person who did it. Null for rows about an event or a venue.
  userId?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  displayName?: string | null;
  email?: string | null;
  avatarUrl?: string | null;
  testAccount?: boolean | null;
  hideFromActivity?: boolean | null;
  profileVisibility?: string | null;

  /** What it was about: the event, idea or group title. */
  subject?: string | null;
  subjectId?: string | null;
  location?: string | null;
  /** venue_deal only: the venue's name, shown in place of a person. */
  actorName?: string | null;
  /** booking only: spots left on the event after this booking. */
  spotsLeft?: number | null;
}

export interface ActivityFeedItem {
  id: string;
  type: ActivityType;
  text: string;
  /** The event, idea or group the row is about (name kept for the old client). */
  experienceName: string | null;
  experienceLocation: string | null;
  /** First name only. Null on rows about an event rather than a person. */
  firstName: string | null;
  avatarUrl: string | null;
  userId: string | null;
  /** Where tapping the row goes, when there is a page for it. */
  href: string | null;
  createdAt: string;
}

/** Types whose row names a person; these are dropped when the person can't be shown. */
const PERSON_TYPES = new Set<ActivityType>([
  "booking", "event_published", "community_event", "idea_posted", "idea_join",
  "member_joined", "group_joined", "review", "check_in",
]);

/**
 * The first word of the person's first name (or of their profile name when
 * the account has none). Never the last name; never anything that looks like
 * an email address.
 */
export function firstNameOf(firstName?: string | null, displayName?: string | null): string | null {
  for (const candidate of [firstName, displayName]) {
    const word = String(candidate ?? "").trim().split(/\s+/)[0] ?? "";
    if (!word || word.includes("@")) continue;
    return word.length > 30 ? word.slice(0, 30) : word;
  }
  return null;
}

/** Test, QA and placeholder accounts, by name (kept from the first version of the feed). */
export function looksLikeTestName(row: Pick<RawActivity, "firstName" | "lastName" | "displayName">): boolean {
  const own = `${row.firstName || ""} ${row.lastName || ""}`.trim();
  const raw = (own || String(row.displayName || "")).toLowerCase().trim();
  return !raw
    || raw.includes("anonymous") || raw.includes("???")
    || raw.includes("test") || raw.startsWith("qa") || raw.includes(" qa");
}

/** Whether the person behind a row may appear in the feed at all. */
export function personIsShowable(row: RawActivity): boolean {
  if (!row.userId) return false;
  if (row.hideFromActivity === true) return false;
  if (row.testAccount === true) return false;
  if (String(row.profileVisibility ?? "").trim().toLowerCase() === "private") return false;
  // Accounts deleted while other records still point at them are anonymised
  // to this address (server/accountDeletion.ts).
  if (/^deleted\+.*@users\.invalid$/i.test(String(row.email ?? ""))) return false;
  if (looksLikeTestName(row)) return false;
  return firstNameOf(row.firstName, row.displayName) !== null;
}

function eventHref(id?: string | null): string | null {
  return id ? `/experiences/${id}` : null;
}

function wordingFor(row: RawActivity, name: string): { text: string; href: string | null } | null {
  const subject = String(row.subject ?? "").trim();
  switch (row.type) {
    case "booking":
      return subject ? { text: `${name} joined ${subject}`, href: eventHref(row.subjectId) } : null;
    case "event_published":
      return subject ? { text: `${name} created ${subject}`, href: eventHref(row.subjectId) } : null;
    case "community_event":
      return subject ? { text: `${name} created a community event: ${subject}`, href: null } : null;
    case "idea_posted":
      return subject ? { text: `${name} posted an idea: ${subject}`, href: null } : null;
    case "idea_join":
      return subject ? { text: `${name} is in for ${subject}`, href: null } : null;
    case "member_joined":
      return { text: `${name} joined the community`, href: null };
    case "group_joined":
      return subject ? { text: `${name} joined the ${subject} group`, href: null } : null;
    case "review":
      return subject ? { text: `${name} reviewed ${subject}`, href: eventHref(row.subjectId) } : null;
    case "check_in":
      return subject ? { text: `${name} checked in at ${subject}`, href: eventHref(row.subjectId) } : null;
    case "venue_deal":
      return subject ? { text: `${name} posted a new deal: ${subject}`, href: null } : null;
    case "event_confirmed":
      return subject ? { text: `${subject} is confirmed — it's happening!`, href: eventHref(row.subjectId) } : null;
    case "low_spots": {
      const left = Number(row.spotsLeft);
      return subject && left > 0
        ? { text: `Only ${left} spot${left === 1 ? "" : "s"} left in ${subject}`, href: eventHref(row.subjectId) }
        : null;
    }
    default:
      return null;
  }
}

function isoOf(value: Date | string): string | null {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/**
 * Turn raw rows into the feed: privacy filter, wording, a "spots left" nudge
 * per busy event, newest first, at most `limit` rows.
 */
export function buildActivityFeed(rows: RawActivity[], limit = 30): ActivityFeedItem[] {
  const items: ActivityFeedItem[] = [];
  const seen = new Set<string>();
  const lowSpotsAdded = new Set<string>();

  const push = (row: RawActivity, name: string | null, avatarUrl: string | null, userId: string | null) => {
    const createdAt = isoOf(row.createdAt);
    const wording = wordingFor(row, name ?? "");
    if (!createdAt || !wording) return;
    const id = `${row.type}-${row.sourceId}`;
    if (seen.has(id)) return;
    seen.add(id);
    items.push({
      id,
      type: row.type,
      text: wording.text,
      experienceName: row.subject ? String(row.subject) : null,
      experienceLocation: row.location ? String(row.location) : null,
      firstName: name,
      avatarUrl,
      userId,
      href: wording.href,
      createdAt,
    });
  };

  for (const row of rows) {
    if (PERSON_TYPES.has(row.type)) {
      if (personIsShowable(row)) {
        push(row, firstNameOf(row.firstName, row.displayName), row.avatarUrl || null, row.userId || null);
      }
      // A busy event gets one "spots left" row, whoever booked it.
      if (row.type === "booking" && row.subjectId && !lowSpotsAdded.has(row.subjectId)) {
        const left = Number(row.spotsLeft);
        if (Number.isFinite(left) && left > 0 && left <= 3) {
          lowSpotsAdded.add(row.subjectId);
          push({ ...row, type: "low_spots", sourceId: row.subjectId }, null, null, null);
        }
      }
      continue;
    }
    if (row.type === "venue_deal") {
      // A venue, not a person: shown by its own name, unless the account that
      // posted it is hidden or a test account.
      if (row.hideFromActivity === true || row.testAccount === true) continue;
      const venueName = String(row.actorName ?? "").trim();
      if (!venueName) continue;
      push(row, venueName, row.avatarUrl || null, null);
      continue;
    }
    push(row, null, null, null);
  }

  return items
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .slice(0, limit);
}
