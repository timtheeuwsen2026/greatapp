import { randomBytes, randomUUID } from "crypto";
import { and, asc, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { creatorProfiles, growthManagers, managedListings, promoterProfiles, users, venues, type GrowthManager, type ManagedListing } from "@shared/schema";
import { claimPath, LISTING_ROLE, type ListingInput, type ListingKind, type PartnerRow } from "@shared/growth";
import { db } from "./db";
import { deleteIfEmpty, GrowthError, handOverListing } from "./listingHandover";
import { storage } from "./storage";
import { removeVenue } from "./venueRemoval";

/** A page a growth manager made, with its name and city as they are now. */
export type LiveListing = ManagedListing & { photoUrl: string | null; setUpBy: string | null };
export type ListingFields = Omit<ListingInput, "kind" | "venueType">;
export type Account = { id: string; email: string | null; role: string | null };

const newToken = () => randomBytes(24).toString("base64url");
const lowerCities = (cities: readonly string[]) => cities.map((city) => city.toLowerCase());
const iso = (value: Date | string | null | undefined) => (value ? new Date(value).toISOString() : null);
const personName = (first?: string | null, last?: string | null) => [first, last].filter(Boolean).join(" ").trim() || null;

/** Who set a page up: the name Tim gave them, else their own. */
const setUpByName = sql<string | null>`(
  select coalesce(nullif(g.name, ''), nullif(trim(concat_ws(' ', u.first_name, u.last_name)), ''))
  from "users" u left join "growth_managers" g on lower(g.email) = lower(u.email)
  where u.id = "managed_listings"."created_by" limit 1)`;

/** A page that is still waiting for its owner. */
const openListing = () => and(isNull(managedListings.claimedAt), isNull(managedListings.removedAt));

async function withPage(listing: ManagedListing | undefined, setUpBy: string | null): Promise<LiveListing | null> {
  if (!listing || listing.removedAt) return null;
  if (listing.kind === "venue") {
    const [venue] = listing.venueId
      ? await db.select({ name: venues.name, city: venues.city, status: venues.status, photo: venues.coverImageUrl, logo: venues.logoUrl }).from(venues).where(eq(venues.id, listing.venueId)).limit(1)
      : [];
    if (!venue || venue.status === "archived") return null;
    return { ...listing, name: venue.name, city: venue.city ?? listing.city, photoUrl: venue.photo || venue.logo || null, setUpBy };
  }
  const owner = listing.claimedBy ?? listing.accountId;
  const profiles = listing.kind === "community" ? creatorProfiles : promoterProfiles;
  const [page] = owner
    ? await db.select({ name: profiles.displayName, city: profiles.city, photo: profiles.profilePhoto }).from(profiles).where(eq(profiles.userId, owner)).limit(1)
    : [];
  if (!page) return null;
  return { ...listing, name: page.name, city: page.city ?? listing.city, photoUrl: page.photo ?? null, setUpBy };
}

async function findListing(where: any): Promise<LiveListing | null> {
  const [row] = await db.select({ listing: managedListings, setUpBy: setUpByName }).from(managedListings).where(where).limit(1);
  return row ? withPage(row.listing, row.setUpBy) : null;
}

const communityColumns = (input: ListingFields) => ({
  displayName: input.name,
  bio: input.bio ?? "",
  location: input.city,
  city: input.city,
  profilePhoto: input.photoUrl,
  category: input.category,
  categoryOther: input.categoryOther,
  socialLinks: input.link ? { website: input.link } : {},
});

const promoterColumns = (input: ListingFields) => ({
  displayName: input.name,
  bio: input.bio ?? "",
  city: input.city,
  profilePhoto: input.photoUrl,
  category: input.category,
  categoryOther: input.categoryOther,
  promoterType: input.promoterType,
  promoterTypeOther: input.promoterTypeOther,
});

export const growthStore = {
  // ── Growth managers ──
  async managerByEmail(email: string): Promise<GrowthManager | null> {
    const [row] = await db.select().from(growthManagers).where(sql`lower(${growthManagers.email}) = ${email.trim().toLowerCase()}`).limit(1);
    return row ?? null;
  },

  async listManagers() {
    const rows = await db
      .select({
        id: growthManagers.id,
        email: growthManagers.email,
        name: growthManagers.name,
        cities: growthManagers.cities,
        createdAt: growthManagers.createdAt,
        hasAccount: sql<boolean>`exists (select 1 from "users" u where lower(u.email) = lower("growth_managers"."email"))`,
        pages: sql<number>`(select count(*)::int from "managed_listings" m join "users" u on u.id = m.created_by where lower(u.email) = lower("growth_managers"."email") and m.removed_at is null)`,
        handedOver: sql<number>`(select count(*)::int from "managed_listings" m join "users" u on u.id = m.created_by where lower(u.email) = lower("growth_managers"."email") and m.removed_at is null and m.claimed_at is not null)`,
      })
      .from(growthManagers)
      .orderBy(asc(growthManagers.createdAt));
    return rows.map((row) => ({ ...row, pages: Number(row.pages) || 0, handedOver: Number(row.handedOver) || 0 }));
  },

  async addManager(input: { email: string; name: string | null; cities: string[]; addedBy: string | null }): Promise<GrowthManager> {
    const [row] = await db.insert(growthManagers).values(input).returning();
    return row;
  },

  async updateManager(id: string, input: { name: string | null; cities: string[] }): Promise<GrowthManager | null> {
    const [row] = await db.update(growthManagers).set({ ...input, updatedAt: new Date() }).where(eq(growthManagers.id, id)).returning();
    return row ?? null;
  },

  async removeManager(id: string): Promise<GrowthManager | null> {
    const [row] = await db.delete(growthManagers).where(eq(growthManagers.id, id)).returning();
    return row ?? null;
  },

  // ── Accounts ──
  /** The account of a login. A new login gets its account here when the site has not made one yet. */
  async accountOfLogin(loginId: string, email: string | null): Promise<Account | null> {
    const own = await storage.getUser(loginId);
    if (own) return own as Account;
    const byEmail = email ? await storage.getUserByEmail(email) : undefined;
    if (byEmail) return byEmail as Account;
    return (await storage.upsertUser({ id: loginId, email: email ?? undefined, firstName: null, lastName: null, profileImageUrl: null, role: "participant" } as any)) as Account;
  },

  async accountByEmail(email: string): Promise<Account | null> {
    const [row] = await db.select({ id: users.id, email: users.email, role: users.role }).from(users).where(sql`lower(${users.email}) = ${email.trim().toLowerCase()}`).limit(1);
    // A guest checkout is no login: there is nobody who could open the page.
    return row && !row.id.startsWith("guest_") ? row : null;
  },

  // ── Pages ──
  /** Every venue, community and promoter in these cities. */
  async partners(cities: readonly string[]): Promise<PartnerRow[]> {
    if (!cities.length) return [];
    const inCities = (column: any) => inArray(sql`lower(${column})`, lowerCities(cities));
    const managed = {
      listingId: managedListings.id,
      claimedAt: managedListings.claimedAt,
      contactEmail: managedListings.contactEmail,
      invitedAt: managedListings.invitedAt,
      claimToken: managedListings.claimToken,
      setUpBy: setUpByName,
      firstName: users.firstName,
      lastName: users.lastName,
    };
    const profileRows = (profiles: typeof creatorProfiles | typeof promoterProfiles, kind: ListingKind) => db
      .select({
        userId: profiles.userId, name: profiles.displayName, city: profiles.city, photo: profiles.profilePhoto,
        completed: profiles.completed, createdAt: profiles.createdAt, ...managed,
      })
      .from(profiles as any)
      .innerJoin(users, eq(users.id, profiles.userId))
      .leftJoin(managedListings, and(
        eq(managedListings.kind, kind),
        isNull(managedListings.removedAt),
        sql`coalesce(${managedListings.claimedBy}, ${managedListings.accountId}) = ${profiles.userId}`,
      ))
      .where(and(inCities(profiles.city), sql`coalesce(${users.testAccount}, false) = false`))
      .orderBy(desc(profiles.createdAt))
      .limit(500);

    const [venueRows, communityRows, promoterRows] = await Promise.all([
      db
        .select({
          id: venues.id, name: venues.name, city: venues.city, status: venues.status, approved: venues.approved, slug: venues.slug,
          photo: venues.coverImageUrl, logo: venues.logoUrl, createdAt: venues.createdAt, ...managed,
        })
        .from(venues)
        .leftJoin(users, eq(users.id, venues.createdBy))
        .leftJoin(managedListings, and(eq(managedListings.venueId, venues.id), isNull(managedListings.removedAt)))
        .where(and(inCities(venues.city), ne(venues.status, "archived")))
        .orderBy(desc(venues.createdAt))
        .limit(500),
      profileRows(creatorProfiles, "community"),
      profileRows(promoterProfiles, "promoter"),
    ]);

    const shared = (row: any) => {
      const unclaimed = !!row.listingId && !row.claimedAt;
      return {
        listingId: row.listingId ?? null,
        unclaimed,
        ownerName: unclaimed ? null : personName(row.firstName, row.lastName),
        setUpBy: row.listingId ? row.setUpBy ?? null : null,
        contactEmail: unclaimed ? row.contactEmail ?? null : null,
        invitedAt: unclaimed ? iso(row.invitedAt) : null,
        claimPath: unclaimed ? claimPath(row.claimToken) : null,
        createdAt: iso(row.createdAt),
      };
    };
    const venueStatus = (row: { status: string | null; approved: boolean | null }): PartnerRow["status"] =>
      row.approved && row.status === "approved" ? "live" : row.status === "pending" ? "review" : row.status === "rejected" ? "rejected" : "draft";

    return [
      ...venueRows.map((row): PartnerRow => ({
        key: `venue:${row.id}`, kind: "venue", venueId: row.id, name: row.name, city: row.city, photoUrl: row.photo || row.logo || null,
        status: venueStatus(row), publicPath: venueStatus(row) === "live" ? `/v/${row.slug || row.id}` : null, ...shared(row),
      })),
      ...(communityRows as any[]).map((row): PartnerRow => ({
        key: `community:${row.userId}`, kind: "community", venueId: null, name: row.name, city: row.city, photoUrl: row.photo ?? null,
        status: row.completed ? "live" : "draft", publicPath: row.completed ? `/communities/${row.userId}` : null, ...shared(row),
      })),
      ...(promoterRows as any[]).map((row): PartnerRow => ({
        key: `promoter:${row.userId}`, kind: "promoter", venueId: null, name: row.name, city: row.city, photoUrl: row.photo ?? null,
        status: row.completed ? "live" : "draft", publicPath: null, ...shared(row),
      })),
    ];
  },

  listing: (id: string) => findListing(eq(managedListings.id, id)),
  listingByToken: (token: string) => findListing(eq(managedListings.claimToken, token)),
  /** The page of this venue while nobody has taken it over. */
  openListingOfVenue: (venueId: string) => findListing(and(eq(managedListings.venueId, venueId), openListing())),

  /** The fields of a community or promoter page, for its edit form. */
  async pageFields(listing: ManagedListing): Promise<Record<string, unknown>> {
    if (listing.kind === "venue" || !listing.accountId) return {};
    if (listing.kind === "community") {
      const [row] = await db.select().from(creatorProfiles).where(eq(creatorProfiles.userId, listing.accountId)).limit(1);
      return row ? { bio: row.bio, photoUrl: row.profilePhoto, link: row.socialLinks?.website ?? null, category: row.category, categoryOther: row.categoryOther } : {};
    }
    const [row] = await db.select().from(promoterProfiles).where(eq(promoterProfiles.userId, listing.accountId)).limit(1);
    return row ? { bio: row.bio, photoUrl: row.profilePhoto, category: row.category, categoryOther: row.categoryOther, promoterType: row.promoterType, promoterTypeOther: row.promoterTypeOther } : {};
  },

  /** A new page on a holding account of its own: no email, so nobody can log in to it. */
  async createListing(input: ListingInput, opts: { createdBy: string; venueSlug: string | null }): Promise<ManagedListing> {
    const accountId = `managed_${randomUUID()}`;
    return db.transaction(async (tx) => {
      await tx.insert(users).values({ id: accountId, email: null, firstName: input.name, role: LISTING_ROLE[input.kind], preferredCity: input.city } as any);
      let venueId: string | null = null;
      if (input.kind === "venue") {
        const [venue] = await tx.insert(venues).values({
          name: input.name,
          city: input.city,
          description: input.bio ?? "",
          venueType: input.venueType ?? "daytime",
          capacity: 0,
          location: "",
          slug: opts.venueSlug,
          website: input.link,
          coverImageUrl: input.photoUrl,
          contactEmail: input.contactEmail,
          createdBy: accountId,
          status: "draft",
          approved: false,
        } as any).returning({ id: venues.id });
        venueId = venue.id;
      } else if (input.kind === "community") {
        await tx.insert(creatorProfiles).values({
          ...communityColumns(input), userId: accountId, experienceLevel: "Experienced", payoutEmail: input.contactEmail ?? "", termsAccepted: false, completed: true,
        } as any);
      } else {
        await tx.insert(promoterProfiles).values({ ...promoterColumns(input), userId: accountId, completed: true } as any);
      }
      const [listing] = await tx.insert(managedListings).values({
        kind: input.kind, accountId, venueId, name: input.name, city: input.city, contactEmail: input.contactEmail, claimToken: newToken(), createdBy: opts.createdBy,
      }).returning();
      return listing;
    });
  },

  async updatePage(listing: ManagedListing, input: ListingFields): Promise<void> {
    await db.transaction(async (tx) => {
      // The row lock keeps an edit from landing on a page that is being handed over.
      const [open] = await tx.select({ id: managedListings.id }).from(managedListings).where(and(eq(managedListings.id, listing.id), openListing())).for("update").limit(1);
      if (!open) throw new GrowthError(409, "This page has an owner now. Only the owner can change it.");
      const accountId = listing.accountId!;
      if (listing.kind === "community") await tx.update(creatorProfiles).set({ ...communityColumns(input), updatedAt: new Date() } as any).where(eq(creatorProfiles.userId, accountId));
      if (listing.kind === "promoter") await tx.update(promoterProfiles).set({ ...promoterColumns(input), updatedAt: new Date() } as any).where(eq(promoterProfiles.userId, accountId));
      await tx.update(managedListings).set({ name: input.name, city: input.city, contactEmail: input.contactEmail, updatedAt: new Date() }).where(eq(managedListings.id, listing.id));
    });
  },

  /** Note where the invite goes. Another address gets a new link, so the old one stops working. */
  async markInvited(listing: ManagedListing, email: string): Promise<ManagedListing | null> {
    const sameAddress = !listing.invitedAt || (listing.contactEmail ?? "").toLowerCase() === email;
    const [row] = await db.update(managedListings)
      .set({ contactEmail: email, invitedAt: new Date(), updatedAt: new Date(), ...(sameAddress ? {} : { claimToken: newToken() }) })
      .where(and(eq(managedListings.id, listing.id), openListing()))
      .returning();
    return row ?? null;
  },

  handOver: handOverListing,

  /** Take an unclaimed page off the site. Records that point at a venue keep it, archived. */
  async removeListing(listing: ManagedListing): Promise<void> {
    const [row] = await db.update(managedListings).set({ removedAt: new Date(), updatedAt: new Date() }).where(and(eq(managedListings.id, listing.id), openListing())).returning({ id: managedListings.id });
    if (!row) throw new GrowthError(409, "This page has an owner now. Only the owner can remove it.");
    if (listing.kind === "venue" && listing.venueId) await removeVenue(listing.venueId);
    if (listing.kind === "community") await db.delete(creatorProfiles).where(eq(creatorProfiles.userId, listing.accountId!));
    if (listing.kind === "promoter") await db.delete(promoterProfiles).where(eq(promoterProfiles.userId, listing.accountId!));
    await deleteIfEmpty(db, listing.accountId!);
  },

  /** Who has the page of this account now, for a link made before the handover. */
  async currentAccountId(accountId: string): Promise<string> {
    if (!accountId.startsWith("managed_")) return accountId;
    const [row] = await db.select({ claimedBy: managedListings.claimedBy }).from(managedListings).where(eq(managedListings.accountId, accountId)).limit(1);
    return row?.claimedBy ?? accountId;
  },
};
export type GrowthStore = typeof growthStore;
