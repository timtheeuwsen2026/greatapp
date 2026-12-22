import type { Express } from "express";
import { and, asc, eq, gte, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { db } from "./db";
import {
  creatorProfiles,
  experiencePartners,
  experiences,
  promoterProfiles,
  sponsorProfiles,
  users,
  venueOpenSlots,
  venues,
} from "@shared/schema";
import { SLOT_SERIES_WINDOW_WEEKS, addDays, openSlotInputSchema, slotIsCurrent, slotIsExpired, withClosedDays } from "@shared/venueOpenSlots";
import { usualTermLines, usualTermsInputSchema } from "@shared/venueUsualTerms";
import { isBrandPromoter } from "@shared/partnerProfiles";
import { isAuthenticated } from "./supabaseAuth";
import { refuseSlotOnUnapprovedVenue } from "./venueSlotGate";
import { blockedDays, bookedBySlot, cityNow, registerSlotBookingRoutes, slotAsInput, slotColumns } from "./slotBookings";
import { registerSlotCheckoutRoutes } from "./slotCheckout";
import { registerSlotCheckoutTermsRoutes } from "./slotCheckoutTerms";
import { registerSlotDateCancellationRoutes, withdrawSlotGuard } from "./slotDateCancellation";
import { registerSavedSlotRoutes } from "./savedSlots";
import { registerVenueSlotMoneyRoutes } from "./venueSlotMoney";
import { withDateExceptions } from "./slotDates";
import { growthStore } from "./growthStore";
import { SlotChangeProblem, applySeriesPlan, bookedTimes, exceptionsOf, planSeriesChange, registerSlotDateRoutes, tellMovedTimes } from "./slotSeries";

/**
 * Venue open slots (board PF4) and the public community and brand profiles
 * (boards PF2, PF3 and PF5). The venue page itself reads /api/v/:slug.
 *
 * Only what each account chose to show is returned: names, pictures, the
 * field they work in, what they look for and offer. Never an email, a payout
 * detail or a phone number. Test accounts are left out, as on the Activity feed.
 */

function signedInId(req: any): string | null {
  return req.user?.claims?.sub || req.user?.id || null;
}

async function isAdmin(userId: string): Promise<boolean> {
  const [user] = await db.select({ role: users.role }).from(users).where(eq(users.id, userId)).limit(1);
  return user?.role === "admin";
}

/** An event anyone may see, from today on. */
function publicUpcoming() {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return and(
    inArray(experiences.status, ["approved", "published"]),
    or(isNull(experiences.hiddenFromPublic), eq(experiences.hiddenFromPublic, false)),
    isNull(experiences.archivedAt),
    gte(experiences.startDate, today),
  );
}

/** What an event row on a profile needs (EventRow in eventBits). */
const EVENT_FIELDS = {
  id: experiences.id,
  slug: experiences.slug,
  title: experiences.title,
  creatorId: experiences.creatorId,
  coverImageUrl: experiences.coverImageUrl,
  gallery: experiences.gallery,
  category: experiences.category,
  activity: experiences.activity,
  startDate: experiences.startDate,
  endDate: experiences.endDate,
  startTime: experiences.startTime,
  location: experiences.location,
  city: experiences.city,
  ticketSkus: experiences.ticketSkus,
  price: experiences.price,
  pricePerPerson: experiences.pricePerPerson,
  currency: experiences.currency,
  maxParticipants: experiences.maxParticipants,
  currentParticipants: experiences.currentParticipants,
};

const COMMUNITY_FIELDS = {
  userId: creatorProfiles.userId,
  displayName: creatorProfiles.displayName,
  profilePhoto: creatorProfiles.profilePhoto,
  tagline: creatorProfiles.tagline,
  bio: creatorProfiles.bio,
  expertiseTags: creatorProfiles.expertiseTags,
  location: creatorProfiles.location,
  city: creatorProfiles.city,
  category: creatorProfiles.category,
  categoryOther: creatorProfiles.categoryOther,
  lookingFor: creatorProfiles.lookingFor,
  lookingForOther: creatorProfiles.lookingForOther,
  openToPerks: creatorProfiles.openToPerks,
  openToPromoters: creatorProfiles.openToPromoters,
  socialLinks: creatorProfiles.socialLinks,
};

const SPONSOR_FIELDS = {
  userId: sponsorProfiles.userId,
  displayName: sponsorProfiles.displayName,
  logoUrl: sponsorProfiles.logoUrl,
  sponsorCategories: sponsorProfiles.sponsorCategories,
  targetAudience: sponsorProfiles.targetAudience,
  offering: sponsorProfiles.offering,
  offerDescription: sponsorProfiles.offerDescription,
  openToContact: sponsorProfiles.openToContact,
};

const PROMOTER_FIELDS = {
  userId: promoterProfiles.userId,
  displayName: promoterProfiles.displayName,
  profilePhoto: promoterProfiles.profilePhoto,
  bio: promoterProfiles.bio,
  promoterType: promoterProfiles.promoterType,
  promoterTypeOther: promoterProfiles.promoterTypeOther,
  city: promoterProfiles.city,
  category: promoterProfiles.category,
  categoryOther: promoterProfiles.categoryOther,
  promotesCategories: promoterProfiles.promotesCategories,
  typicalReach: promoterProfiles.typicalReach,
  openToCommissionDeals: promoterProfiles.openToCommissionDeals,
};

const notTestAccount = () => or(isNull(users.testAccount), eq(users.testAccount, false));

async function upcomingEventsBy(creatorIds: string[], limitEach: number) {
  if (!creatorIds.length) return new Map<string, any[]>();
  const rows = await db
    .select(EVENT_FIELDS)
    .from(experiences)
    .where(and(inArray(experiences.creatorId, creatorIds), publicUpcoming()))
    .orderBy(asc(experiences.startDate))
    .limit(2000);
  const byCreator = new Map<string, any[]>();
  for (const row of rows) {
    const list = byCreator.get(row.creatorId) ?? [];
    list.push(row);
    byCreator.set(row.creatorId, list);
  }
  if (limitEach > 0) byCreator.forEach((list, key) => byCreator.set(key, list.slice(0, limitEach)));
  return byCreator;
}

/**
 * The public slots of approved venues that still have a day to come, each
 * with its venue's name, page, city, picture and place: Events lists them
 * beside the events of the city (Tim, 7 Dec).
 */
async function currentSlots(venueId?: string) {
  const rows = await db
    .select({
      slot: venueOpenSlots,
      venueName: venues.name,
      venueSlug: venues.slug,
      venueCity: venues.city,
      venueCover: venues.coverImageUrl,
      venueLatitude: venues.latitude,
      venueLongitude: venues.longitude,
      // A slot without its own house rules shows the venue's (point 122.5).
      venueHouseRules: venues.houseRules,
    })
    .from(venueOpenSlots)
    .innerJoin(venues, eq(venueOpenSlots.venueId, venues.id))
    .where(and(
      eq(venueOpenSlots.status, "published"),
      eq(venues.approved, true),
      venueId ? eq(venueOpenSlots.venueId, venueId) : undefined,
    ))
    .orderBy(asc(venueOpenSlots.startsOn))
    .limit(1000);
  const today = cityNow().day;
  const now = new Date();
  const live = rows
    // A slot the venue has not confirmed for a month has expired (79a(13));
    // a weekly paid or no-end series does not (point 122.2).
    .filter(({ slot }) => slotIsCurrent(slot, today) && !slotIsExpired(slot, now));
  // People booked per day and start time, so a card can say how many spots are left.
  const booked = await bookedBySlot(live.map(({ slot }) => slot.id), today);
  // Cancelled and changed dates, applied by the shared date helpers (122.2).
  const dated = await withDateExceptions(live.map(({ slot }) => slot), today);
  // Days a venue closed are not offered either: the Book sheet leaves them
  // out, so a card must not name them.
  const until = addDays(today, SLOT_SERIES_WINDOW_WEEKS * 7 + 7 * 53);
  const venueIds = Array.from(new Set(live.map(({ slot }) => slot.venueId)));
  const closed = new Map(await Promise.all(venueIds.map(async (id) => [id, await blockedDays(id, today, until)] as const)));
  const slots = dated.map((slot) => withClosedDays(slot, closed.get(slot.venueId) ?? []));
  return live.map(({ slot, ...venue }, index) => ({ ...slots[index], ...venue, booked: booked.get(slot.id) ?? {} }));
}

export function registerProfileAndSlotRoutes(app: Express) {
  // ── Venue open slots ──────────────────────────────────────────────────────

  app.get("/api/venue-open-slots", async (req: any, res) => {
    try {
      const venueId = req.query?.venueId ? String(req.query.venueId) : undefined;
      res.json(await currentSlots(venueId));
    } catch (error) {
      console.error("Error loading open slots:", error);
      res.status(500).json({ message: "Failed to load open slots" });
    }
  });

  app.get("/api/venue-open-slots/mine", isAuthenticated, async (req: any, res) => {
    try {
      const userId = signedInId(req);
      if (!userId) return res.status(401).json({ message: "Unauthorized" });
      const rows = await db
        .select({ slot: venueOpenSlots, venueName: venues.name, venueSlug: venues.slug })
        .from(venueOpenSlots)
        .innerJoin(venues, eq(venueOpenSlots.venueId, venues.id))
        .where(and(eq(venues.createdBy, userId), ne(venueOpenSlots.status, "withdrawn")))
        .orderBy(asc(venueOpenSlots.startsOn));
      const today = cityNow().day;
      const booked = await bookedBySlot(rows.map(({ slot }) => slot.id), today);
      // Changed and cancelled dates, also of the weeks just gone (the planner goes back).
      const slots = await withDateExceptions(rows.map(({ slot }) => slot), addDays(today, -60));
      res.json(rows.map(({ venueName, venueSlug }, index) => ({ ...slots[index], venueName, venueSlug, booked: booked.get(slots[index].id) ?? {} })));
    } catch (error) {
      console.error("Error loading own open slots:", error);
      res.status(500).json({ message: "Failed to load your open slots" });
    }
  });

  app.post("/api/venue-open-slots", isAuthenticated, async (req: any, res) => {
    try {
      if (await refuseSlotOnUnapprovedVenue(req, res)) return;
      const userId = signedInId(req);
      if (!userId) return res.status(401).json({ message: "Unauthorized" });
      const parsed = openSlotInputSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return res.status(400).json({ message: parsed.error.issues[0]?.message || "Check the slot details" });
      }
      const input = parsed.data;
      const [venue] = await db.select().from(venues).where(eq(venues.id, input.venueId)).limit(1);
      if (!venue) return res.status(404).json({ message: "Venue not found" });
      if (venue.createdBy !== userId && !(await isAdmin(userId))) {
        return res.status(403).json({ message: "Only the venue can open a slot here" });
      }
      // Always a new row: POST never takes an id, so it can't replace a slot (Tim, 9 Dec).
      const [slot] = await db
        .insert(venueOpenSlots)
        .values({
          venueId: venue.id,
          createdBy: userId,
          ...slotColumns(input, venue.addonCatalog),
          confirmedAt: new Date(),
        })
        .returning();
      res.status(201).json(slot);
    } catch (error) {
      console.error("Error opening a slot:", error);
      res.status(500).json({ message: "Failed to open that slot" });
    }
  });

  /** The slot and whether this account may change it. */
  async function ownSlot(req: any, res: any) {
    const userId = signedInId(req);
    if (!userId) {
      res.status(401).json({ message: "Unauthorized" });
      return null;
    }
    const [row] = await db
      .select({ slot: venueOpenSlots, ownerId: venues.createdBy })
      .from(venueOpenSlots)
      .innerJoin(venues, eq(venueOpenSlots.venueId, venues.id))
      .where(eq(venueOpenSlots.id, req.params.id))
      .limit(1);
    if (!row) {
      res.status(404).json({ message: "Slot not found" });
      return null;
    }
    if (row.ownerId !== userId && !(await isAdmin(userId))) {
      res.status(403).json({ message: "Only the venue can change this slot" });
      return null;
    }
    return row.slot;
  }

  // Edit a slot from the Schedule (board D7): tap a block, or drag it to
  // another day or time. Saving counts as confirming it is still open.
  app.put("/api/venue-open-slots/:id", isAuthenticated, async (req: any, res) => {
    try {
      if (await refuseSlotOnUnapprovedVenue(req, res)) return;
      const slot = await ownSlot(req, res);
      if (!slot) return;
      // The venue stays the slot's venue: a slot is never moved to another venue.
      // What the body leaves out keeps its value (a drag sends only the time).
      const parsed = openSlotInputSchema.safeParse({ ...slotAsInput(slot), ...(req.body ?? {}), venueId: slot.venueId });
      if (!parsed.success) {
        return res.status(400).json({ message: parsed.error.issues[0]?.message || "Check the slot details" });
      }
      const input = parsed.data;
      const [venue] = await db
        .select({ addonCatalog: venues.addonCatalog, name: venues.name, coverImageUrl: venues.coverImageUrl })
        .from(venues)
        .where(eq(venues.id, slot.venueId))
        .limit(1);
      const now = cityNow();
      // Point 122.2: a change of the series reaches the dates already booked.
      // Their hidden events get the new time, price and spots for future
      // buyers; a change that would leave booked people without their date,
      // time or spot is refused.
      const result = await db.transaction(async (tx) => {
        await tx.execute(sql`SELECT id FROM venue_open_slots WHERE id = ${slot.id} FOR UPDATE`);
        const [current] = await tx.select().from(venueOpenSlots).where(eq(venueOpenSlots.id, slot.id)).limit(1);
        const columns = slotColumns(input, venue?.addonCatalog, (current.addons ?? []) as any);
        const exceptions = await exceptionsOf(tx, slot.id, now.day);
        const plan = planSeriesChange(
          { series: current, exceptions },
          { series: { ...current, ...columns }, exceptions },
          await bookedTimes(tx, slot.id, now.day),
          now,
        );
        if (plan.problem) throw new SlotChangeProblem(409, plan.problem);
        const [updated] = await tx
          .update(venueOpenSlots)
          .set({ ...columns, confirmedAt: new Date(), updatedAt: new Date() })
          .where(eq(venueOpenSlots.id, slot.id))
          .returning();
        await applySeriesPlan(tx, slot.id, plan, { name: venue?.name ?? "", coverImageUrl: venue?.coverImageUrl ?? null });
        return { updated, plan };
      });
      await tellMovedTimes(result.updated, venue?.name ?? null, result.plan);
      res.json(result.updated);
    } catch (error) {
      if (error instanceof SlotChangeProblem) return res.status(error.status).json({ message: error.message });
      console.error("Error editing a slot:", error);
      res.status(500).json({ message: "Failed to save that slot" });
    }
  });

  // "Still open": the venue confirms the slot, so it does not expire.
  app.post("/api/venue-open-slots/:id/confirm", isAuthenticated, async (req: any, res) => {
    try {
      const slot = await ownSlot(req, res);
      if (!slot) return;
      const [updated] = await db
        .update(venueOpenSlots)
        .set({ confirmedAt: new Date() })
        .where(eq(venueOpenSlots.id, slot.id))
        .returning();
      res.json(updated);
    } catch (error) {
      console.error("Error confirming a slot:", error);
      res.status(500).json({ message: "Failed to confirm that slot" });
    }
  });

  // ── Usual terms (Slot 6) ──────────────────────────────────────────────────
  // Public: Match cards and the deal room show them with amounts (79a(1)).

  app.get("/api/venues/:venueId/usual-terms", async (req: any, res) => {
    try {
      const [venue] = await db
        .select({ id: venues.id, usualTerms: venues.usualTerms, askMeFirst: venues.askMeFirst })
        .from(venues)
        .where(eq(venues.id, req.params.venueId))
        .limit(1);
      if (!venue) return res.status(404).json({ message: "Venue not found" });
      const terms = venue.usualTerms?.terms ?? [];
      res.json({ terms, askMeFirst: venue.askMeFirst, lines: usualTermLines({ terms }) });
    } catch (error) {
      console.error("Error loading usual terms:", error);
      res.status(500).json({ message: "Failed to load the usual terms" });
    }
  });

  app.put("/api/venues/:venueId/usual-terms", isAuthenticated, async (req: any, res) => {
    try {
      const userId = signedInId(req);
      if (!userId) return res.status(401).json({ message: "Unauthorized" });
      const [venue] = await db.select({ id: venues.id, createdBy: venues.createdBy }).from(venues).where(eq(venues.id, req.params.venueId)).limit(1);
      if (!venue) return res.status(404).json({ message: "Venue not found" });
      if (venue.createdBy !== userId && !(await isAdmin(userId))) {
        return res.status(403).json({ message: "Only the venue can set its usual terms" });
      }
      const parsed = usualTermsInputSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return res.status(400).json({ message: parsed.error.issues[0]?.message || "Check the terms" });
      }
      const terms = parsed.data.terms as any;
      const [updated] = await db
        .update(venues)
        .set({ usualTerms: { terms }, askMeFirst: parsed.data.askMeFirst, updatedAt: new Date() })
        .where(eq(venues.id, venue.id))
        .returning({ usualTerms: venues.usualTerms, askMeFirst: venues.askMeFirst });
      res.json({ terms: updated.usualTerms?.terms ?? [], askMeFirst: updated.askMeFirst, lines: usualTermLines(updated.usualTerms) });
    } catch (error) {
      console.error("Error saving usual terms:", error);
      res.status(500).json({ message: "Failed to save the usual terms" });
    }
  });

  app.patch("/api/venue-open-slots/:id", isAuthenticated, async (req: any, res) => {
    try {
      const userId = signedInId(req);
      if (!userId) return res.status(401).json({ message: "Unauthorized" });
      const status = String(req.body?.status || "");
      if (!["published", "draft", "withdrawn"].includes(status)) {
        return res.status(400).json({ message: "Choose publish, draft or withdraw" });
      }
      const [row] = await db
        .select({ slot: venueOpenSlots, ownerId: venues.createdBy })
        .from(venueOpenSlots)
        .innerJoin(venues, eq(venueOpenSlots.venueId, venues.id))
        .where(eq(venueOpenSlots.id, req.params.id))
        .limit(1);
      if (!row) return res.status(404).json({ message: "Slot not found" });
      if (row.ownerId !== userId && !(await isAdmin(userId))) {
        return res.status(403).json({ message: "Only the venue can change this slot" });
      }
      // Taken down with people booked: the venue sees who first, and on
      // confirming their dates are cancelled and refunded in full (122.4).
      if (status === "withdrawn") {
        const guard = await withdrawSlotGuard(row.slot.id, userId, req.body?.cancelBookings === true);
        if (guard) return res.status(guard.status).json(guard.body);
      }
      const [updated] = await db
        .update(venueOpenSlots)
        .set({ status, updatedAt: new Date() })
        .where(eq(venueOpenSlots.id, row.slot.id))
        .returning();
      res.json(updated);
    } catch (error) {
      console.error("Error updating a slot:", error);
      res.status(500).json({ message: "Failed to update that slot" });
    }
  });

  // Bookable times and the spots held on them (La Huella, 10 Dec), paid
  // times through the event checkout and saved slots (Tim, 11 Dec).
  registerSlotBookingRoutes(app);
  registerSlotCheckoutRoutes(app);
  // The checkout's refund policy and house rules, and the venue cancelling a date (122.4).
  registerSlotCheckoutTermsRoutes(app);
  registerSlotDateCancellationRoutes(app);
  registerSavedSlotRoutes(app);
  registerVenueSlotMoneyRoutes(app);
  // Edit this date (point 122.2).
  registerSlotDateRoutes(app);

  // ── Communities ───────────────────────────────────────────────────────────

  app.get("/api/profiles/communities", async (_req, res) => {
    try {
      const rows = await db
        .select(COMMUNITY_FIELDS)
        .from(creatorProfiles)
        .innerJoin(users, eq(users.id, creatorProfiles.userId))
        .where(and(eq(creatorProfiles.completed, true), notTestAccount()))
        .limit(500);
      const events = await upcomingEventsBy(rows.map((row) => row.userId), 0);
      const list = rows.map((row) => {
        const upcoming = events.get(row.userId) ?? [];
        const { bio: _bio, socialLinks: _links, ...card } = row;
        return {
          ...card,
          upcomingCount: upcoming.length,
          nextEvent: upcoming[0]
            ? { id: upcoming[0].id, slug: upcoming[0].slug, title: upcoming[0].title, startDate: upcoming[0].startDate }
            : null,
        };
      });
      // Communities with something coming up first, then by name.
      list.sort((a, b) =>
        (b.upcomingCount > 0 ? 1 : 0) - (a.upcomingCount > 0 ? 1 : 0)
        || String(a.displayName).localeCompare(String(b.displayName)));
      res.json(list);
    } catch (error) {
      console.error("Error loading communities:", error);
      res.status(500).json({ message: "Failed to load communities" });
    }
  });

  app.get("/api/profiles/communities/:userId", async (req, res) => {
    try {
      // A link from before the owner took the page over still finds it.
      const userId = await growthStore.currentAccountId(req.params.userId);
      const [row] = await db
        .select(COMMUNITY_FIELDS)
        .from(creatorProfiles)
        .innerJoin(users, eq(users.id, creatorProfiles.userId))
        .where(and(eq(creatorProfiles.userId, userId), eq(creatorProfiles.completed, true), notTestAccount()))
        .limit(1);
      if (!row) return res.status(404).json({ message: "Community not found" });
      const events = await upcomingEventsBy([row.userId], 0);
      const upcoming = events.get(row.userId) ?? [];
      const links = (row.socialLinks || {}) as { website?: string; instagram?: string };
      res.json({
        ...row,
        socialLinks: { website: links.website || null, instagram: links.instagram || null },
        upcomingCount: upcoming.length,
        events: upcoming.slice(0, 6),
      });
    } catch (error) {
      console.error("Error loading a community:", error);
      res.status(500).json({ message: "Failed to load that community" });
    }
  });

  // ── Brands (a sponsor profile, a brand promoter, or both) ─────────────────

  async function loadBrands(userId?: string) {
    const [sponsors, promoters] = await Promise.all([
      db
        .select(SPONSOR_FIELDS)
        .from(sponsorProfiles)
        .innerJoin(users, eq(users.id, sponsorProfiles.userId))
        .where(and(
          eq(sponsorProfiles.completed, true),
          or(isNull(sponsorProfiles.openToContact), eq(sponsorProfiles.openToContact, true)),
          notTestAccount(),
          userId ? eq(sponsorProfiles.userId, userId) : undefined,
        ))
        .limit(500),
      db
        .select(PROMOTER_FIELDS)
        .from(promoterProfiles)
        .innerJoin(users, eq(users.id, promoterProfiles.userId))
        .where(and(
          eq(promoterProfiles.completed, true),
          eq(promoterProfiles.promoterType, "brand"),
          notTestAccount(),
          userId ? eq(promoterProfiles.userId, userId) : undefined,
        ))
        .limit(500),
    ]);
    const byUser = new Map<string, { userId: string; sponsor: any; promoter: any }>();
    for (const sponsor of sponsors) byUser.set(sponsor.userId, { userId: sponsor.userId, sponsor, promoter: null });
    for (const promoter of promoters.filter(isBrandPromoter)) {
      const entry = byUser.get(promoter.userId) ?? { userId: promoter.userId, sponsor: null, promoter: null };
      entry.promoter = promoter;
      byUser.set(promoter.userId, entry);
    }
    return Array.from(byUser.values()).map((entry) => ({
      ...entry,
      displayName: entry.sponsor?.displayName || entry.promoter?.displayName || "Brand",
      photo: entry.sponsor?.logoUrl || entry.promoter?.profilePhoto || null,
    }));
  }

  app.get("/api/profiles/brands", async (_req, res) => {
    try {
      const list = await loadBrands();
      list.sort((a, b) => a.displayName.localeCompare(b.displayName));
      res.json(list);
    } catch (error) {
      console.error("Error loading brands:", error);
      res.status(500).json({ message: "Failed to load brands" });
    }
  });

  app.get("/api/profiles/brands/:userId", async (req, res) => {
    try {
      const [brand] = await loadBrands(req.params.userId);
      if (!brand) return res.status(404).json({ message: "Brand not found" });
      // "Seen at": public events where they are a confirmed partner.
      const seenAt = await db
        .select({ id: experiences.id, slug: experiences.slug, title: experiences.title, startDate: experiences.startDate })
        .from(experiencePartners)
        .innerJoin(experiences, eq(experiencePartners.experienceId, experiences.id))
        .where(and(
          eq(experiencePartners.partnerUserId, brand.userId),
          eq(experiencePartners.status, "confirmed"),
          inArray(experiences.status, ["approved", "published"]),
          or(isNull(experiences.hiddenFromPublic), eq(experiences.hiddenFromPublic, false)),
        ))
        .orderBy(sql`${experiences.startDate} DESC`)
        .limit(6);
      res.json({ ...brand, seenAt });
    } catch (error) {
      console.error("Error loading a brand:", error);
      res.status(500).json({ message: "Failed to load that brand" });
    }
  });
}
