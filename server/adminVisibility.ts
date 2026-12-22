import type { Express } from "express";
import { sql, type SQL } from "drizzle-orm";
import { creatorProfiles, promoterProfiles, serviceProviders, sponsorProfiles, users, venues } from "@shared/schema";
import { db } from "./db";
import { getSupabaseAdminClient } from "./supabaseAuth";

/**
 * Nothing goes missing in Admin (Tim, 21 Dec: PRTNBAR signed up and was "not
 * visible anywhere"; the Ubud venues could not be found to delete them).
 *
 * Three ways an account or listing was invisible, and what shows it now:
 *   - Admin opens on one city. A business account or venue without a city now
 *     shows in every city, and the page says how many rows the city hides.
 *   - Searching a business by its name only looked at people's own names.
 *   - Someone who signed up but never confirmed their email has no account
 *     here yet, only a login. Those are listed as unfinished sign-ups.
 */

const lower = (city: string) => sql`lower(${city})`;

// Written out on purpose. In a select from one table Drizzle drops the table
// name from a column inside `sql`, so "created_by = users.id" became
// "created_by = id" and compared a venue with itself: Admin said "No venue
// listing created" and 0 tickets for every account.
const USER_ID = sql.raw(`"users"."id"`);
const USER_CITY = sql.raw(`"users"."preferred_city"`);
const USER_ROLE = sql.raw(`"users"."role"`);

/** How many bookings or venues an account has, for the Users list. */
export function accountCount(table: "bookings" | "venues", statuses?: readonly string[]) {
  const owner = sql.raw(table === "bookings" ? "t.user_id" : "t.created_by");
  const only = statuses?.length ? sql` and t.status::text in (${sql.join(statuses.map((status) => sql`${status}`), sql`, `)})` : sql``;
  return sql<number>`(select count(*)::int from ${sql.raw(`"${table}"`)} t where ${owner} = ${USER_ID}${only})`;
}

export function accountLastBooking() {
  return sql<Date | null>`(select max(t.created_at) from "bookings" t where t.user_id = ${USER_ID})`;
}

export function accountHasParticipantProfile() {
  return sql<boolean>`exists(select 1 from "participant_profiles" t where t.user_id = ${USER_ID})`;
}

/** Every business name an account carries: its venues and its profiles. */
export function accountNameMatches(search: string): SQL {
  const words = `%${search}%`;
  return sql`(
    exists (select 1 from ${venues} v where v.created_by = ${USER_ID} and v.name ilike ${words})
    or exists (select 1 from ${creatorProfiles} cp where cp.user_id = ${USER_ID} and cp.display_name ilike ${words})
    or exists (select 1 from ${promoterProfiles} pp where pp.user_id = ${USER_ID} and pp.display_name ilike ${words})
    or exists (select 1 from ${sponsorProfiles} sp where sp.user_id = ${USER_ID} and sp.display_name ilike ${words})
    or exists (select 1 from ${serviceProviders} s where s.created_by = ${USER_ID} and s.name ilike ${words})
  )`;
}

/** The names themselves, shown under the person in the list. */
export function accountBusinessNames() {
  return sql<string[] | null>`(
    select array_agg(distinct n.name) from (
      select v.name from ${venues} v where v.created_by = ${USER_ID}
      union all select cp.display_name from ${creatorProfiles} cp where cp.user_id = ${USER_ID}
      union all select pp.display_name from ${promoterProfiles} pp where pp.user_id = ${USER_ID}
      union all select sp.display_name from ${sponsorProfiles} sp where sp.user_id = ${USER_ID}
      union all select s.name from ${serviceProviders} s where s.created_by = ${USER_ID}
    ) n where n.name is not null and n.name <> ''
  )`;
}

/** A page a growth manager made stands on an account of its own: say so, it is no customer. */
export function accountHoldingPage() {
  return sql<"open" | "handed_over" | null>`(
    select case when m.claimed_at is null and m.removed_at is null then 'open' else 'handed_over' end
    from "managed_listings" m where m.account_id = ${USER_ID} limit 1
  )`;
}

/** One of the account's own cities: chosen, or on a profile or venue it has. */
export function accountCity() {
  return sql<string | null>`coalesce(
    nullif(nullif(${USER_CITY}, ''), 'all'),
    (select nullif(cp.city, '') from ${creatorProfiles} cp where cp.user_id = ${USER_ID} and nullif(cp.city, '') is not null limit 1),
    (select nullif(pp.city, '') from ${promoterProfiles} pp where pp.user_id = ${USER_ID} and nullif(pp.city, '') is not null limit 1),
    (select nullif(v.city, '') from ${venues} v where v.created_by = ${USER_ID} and nullif(v.city, '') is not null limit 1)
  )`;
}

/** An account in a city: chosen there, or with a profile or venue there. */
export function accountInCity(city: string): SQL {
  return sql`(lower(${USER_CITY}) = ${lower(city)}
    or exists (select 1 from ${creatorProfiles} cp where cp.user_id = ${USER_ID} and lower(cp.city) = ${lower(city)})
    or exists (select 1 from ${promoterProfiles} pp where pp.user_id = ${USER_ID} and lower(pp.city) = ${lower(city)})
    or exists (select 1 from ${venues} v where v.created_by = ${USER_ID} and lower(v.city) = ${lower(city)})
    or (${USER_ROLE} <> 'participant' and ${accountCity()} is null))`;
}

/** A venue in a city, or one that names no city yet: that one has to be seen somewhere. */
export function venueInCity(city: string): SQL {
  return sql`(lower(${venues.city}) = ${lower(city)} or coalesce(trim(${venues.city}), '') = '')`;
}

// ── Unfinished sign-ups ─────────────────────────────────────────────────────

export type AuthLogin = {
  id: string;
  email?: string | null;
  created_at?: string | null;
  email_confirmed_at?: string | null;
  confirmed_at?: string | null;
  user_metadata?: Record<string, any> | null;
};

export type UnfinishedSignup = {
  id: string;
  email: string;
  firstName: string | null;
  role: string | null;
  createdAt: string | null;
  /** False: never opened the link in the email. True: opened it, but never came in. */
  emailConfirmed: boolean;
};

/** Logins that have no account on Great, newest first. */
export function unfinishedSignups(
  logins: AuthLogin[],
  accounts: Array<{ id: string; email: string | null }>,
  search = "",
): UnfinishedSignup[] {
  const ids = new Set(accounts.map((account) => account.id));
  const emails = new Set(accounts.map((account) => (account.email ?? "").trim().toLowerCase()).filter(Boolean));
  const wanted = search.trim().toLowerCase();
  return logins
    .filter((login) => {
      const email = (login.email ?? "").trim().toLowerCase();
      return !!email && !ids.has(login.id) && !emails.has(email);
    })
    .map((login) => ({
      id: login.id,
      email: String(login.email).trim().toLowerCase(),
      firstName: typeof login.user_metadata?.first_name === "string" && login.user_metadata.first_name.trim() ? login.user_metadata.first_name.trim() : null,
      role: typeof login.user_metadata?.selected_role === "string" ? login.user_metadata.selected_role : null,
      createdAt: login.created_at ?? null,
      emailConfirmed: !!(login.email_confirmed_at || login.confirmed_at),
    }))
    .filter((row) => !wanted || row.email.includes(wanted) || (row.firstName ?? "").toLowerCase().includes(wanted))
    .sort((a, b) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")));
}

const PAGE_SIZE = 1000;
const MAX_PAGES = 20;

/** Every login in the login system, or null when it is not connected (the demo). */
async function loadLogins(): Promise<AuthLogin[] | null> {
  const admin = getSupabaseAdminClient();
  if (!admin) return null;
  const all: AuthLogin[] = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: PAGE_SIZE });
    if (error) throw error;
    const batch = (data?.users ?? []) as AuthLogin[];
    all.push(...batch);
    if (batch.length < PAGE_SIZE) break;
  }
  return all;
}

async function loadAccounts(): Promise<Array<{ id: string; email: string | null }>> {
  return db.select({ id: users.id, email: users.email }).from(users);
}

export function registerAdminVisibilityRoutes(app: Express, deps: {
  isAuthenticated: any;
  isAdmin: (req: any) => Promise<boolean>;
  /** Emails a fresh link that confirms the address and signs them in. */
  sendFreshLink: (req: any, email: string) => Promise<boolean>;
  loadLogins?: () => Promise<AuthLogin[] | null>;
  loadAccounts?: () => Promise<Array<{ id: string; email: string | null }>>;
}) {
  const logins = deps.loadLogins ?? loadLogins;
  const accounts = deps.loadAccounts ?? loadAccounts;

  app.get("/api/admin/unfinished-signups", deps.isAuthenticated, async (req: any, res) => {
    try {
      if (!(await deps.isAdmin(req))) return res.status(403).json({ message: "Admin access required" });
      res.set("Cache-Control", "private, no-store");
      const [found, known] = await Promise.all([logins(), accounts()]);
      if (!found) return res.json({ available: false, items: [] });
      res.json({ available: true, items: unfinishedSignups(found, known, String(req.query.search ?? "")) });
    } catch (error) {
      console.error("Error loading unfinished sign-ups:", error);
      res.status(500).json({ message: "Could not load unfinished sign-ups" });
    }
  });

  app.post("/api/admin/unfinished-signups/resend", deps.isAuthenticated, async (req: any, res) => {
    try {
      if (!(await deps.isAdmin(req))) return res.status(403).json({ message: "Admin access required" });
      const email = String(req.body?.email ?? "").trim().toLowerCase();
      const [found, known] = await Promise.all([logins(), accounts()]);
      if (!unfinishedSignups(found ?? [], known).some((row) => row.email === email)) {
        return res.status(404).json({ message: "This person has finished signing up, or never started" });
      }
      if (!(await deps.sendFreshLink(req, email))) {
        return res.status(502).json({ message: "The email could not be sent. Try again in a minute." });
      }
      res.json({ message: `A new link is on its way to ${email}` });
    } catch (error) {
      console.error("Error sending a new sign-up link:", error);
      res.status(500).json({ message: "The email could not be sent" });
    }
  });
}
