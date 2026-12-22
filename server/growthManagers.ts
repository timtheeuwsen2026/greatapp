import type { Express } from "express";
import { LIVE_CITIES } from "@shared/cities";
import {
  claimPath, coversCity, growthManagerInputSchema, handoverEmailSchema, LISTING_HOME, LISTING_KIND_WORD, listingInputSchema,
  type ListingKind,
} from "@shared/growth";
import { growthMails, type GrowthMails } from "./growthMails";
import { growthStore, type GrowthStore, type LiveListing } from "./growthStore";
import { GrowthError } from "./listingHandover";

/**
 * Growth managers (Tim, 21 Dec, point 123).
 *
 * A growth manager is a person on Tim's list, by email, with cities. It is not
 * the admin role: every admin and payout route asks for an admin and keeps
 * refusing them. What they can do is exactly what this file offers:
 *   - see the venues, communities and promoters of their cities;
 *   - make new ones there, and edit or remove them until the owner has them;
 *   - hand one over: assign it to an account, or send its owner a link.
 */

type Access = { admin: boolean; cities: string[]; name: string | null };

const emailOf = (req: any): string | null => {
  const email = req.user?.claims?.email ?? req.user?.email;
  return typeof email === "string" && email.trim() ? email.trim().toLowerCase() : null;
};
const loginOf = (req: any): string | null => req.user?.claims?.sub ?? req.user?.id ?? null;

/** The cities of a growth manager, or null for everybody else. */
export async function growthCitiesOf(req: any, store: Pick<GrowthStore, "managerByEmail"> = growthStore): Promise<string[] | null> {
  const email = emailOf(req);
  if (!email) return null;
  try {
    const manager = await store.managerByEmail(email);
    return manager?.cities?.length ? manager.cities : null;
  } catch (error) {
    // No answer is no access.
    console.error("[growth] could not look up a growth manager:", error);
    return null;
  }
}

/** For the venue routes: a growth manager may work on a venue of their city that has no owner yet. */
export async function managesUnclaimedVenue(
  req: any,
  venueId: string,
  nextCity?: string | null,
  store: Pick<GrowthStore, "managerByEmail" | "openListingOfVenue"> = growthStore,
): Promise<boolean> {
  const cities = await growthCitiesOf(req, store);
  if (!cities) return false;
  try {
    const listing = await store.openListingOfVenue(venueId);
    // It stays in their cities: they cannot move it to one they do not manage.
    return !!listing && coversCity(cities, listing.city) && (nextCity == null || coversCity(cities, nextCity));
  } catch (error) {
    console.error("[growth] could not look up a venue page:", error);
    return false;
  }
}

export function registerGrowthRoutes(app: Express, deps: {
  isAuthenticated: any;
  isAdmin: (req: any) => Promise<boolean>;
  baseUrl: (req: any) => string;
  /** An address for a new venue that no other venue has. */
  venueSlug: (name: string, city: string) => Promise<string>;
  /** The site's own rule for a finished community profile: approved at once, or after a check by an admin. */
  approveCommunity: (accountId: string) => Promise<unknown>;
  /** The referral code of someone who becomes a promoter. */
  ensureReferralCode: (accountId: string) => Promise<unknown>;
  /** A notice in the bell. Never throws. */
  tell: (notice: { userId: string; noticeKey: string; kind: string; title: string; body: string; link: string }) => Promise<void>;
  store?: GrowthStore;
  mails?: GrowthMails;
}) {
  const store = deps.store ?? growthStore;
  const mails = deps.mails ?? growthMails;

  async function accessOf(req: any): Promise<Access> {
    const email = emailOf(req);
    const [admin, manager] = await Promise.all([deps.isAdmin(req), email ? store.managerByEmail(email) : null]);
    if (admin) return { admin, cities: LIVE_CITIES.map((city) => city.name), name: manager?.name ?? null };
    if (manager?.cities?.length) return { admin: false, cities: manager.cities, name: manager.name };
    throw new GrowthError(403, "Only a growth manager can do this");
  }

  /** The page, when this person may change it: made by a growth manager, no owner yet, in their city. */
  async function openPage(req: any): Promise<{ access: Access; listing: LiveListing }> {
    const access = await accessOf(req);
    const listing = await store.listing(String(req.params.id));
    if (!listing || (!access.admin && !coversCity(access.cities, listing.city))) throw new GrowthError(404, "This page was not found in your cities");
    if (listing.claimedAt) throw new GrowthError(409, "This page has an owner now. Only the owner can change it.");
    return { access, listing };
  }

  const readable = (error: { issues: Array<{ message: string }> }) => error.issues[0]?.message || "Check the form";
  const handle = (what: string, work: (req: any, res: any) => Promise<unknown>) => async (req: any, res: any) => {
    try {
      res.set("Cache-Control", "private, no-store");
      await work(req, res);
    } catch (error) {
      if (error instanceof GrowthError) return res.status(error.status).json({ message: error.message });
      console.error(`[growth] ${what} failed:`, error);
      res.status(500).json({ message: "Something went wrong. Please try again." });
    }
  };
  const page = (listing: LiveListing) => ({ id: listing.id, kind: listing.kind as ListingKind, name: listing.name, city: listing.city });

  // ── Setting partners up ───────────────────────────────────────────────────

  app.get("/api/growth/partners", deps.isAuthenticated, handle("loading partners", async (req, res) => {
    const access = await accessOf(req);
    res.json({ cities: access.cities, items: await store.partners(access.cities) });
  }));

  app.post("/api/growth/listings", deps.isAuthenticated, handle("making a page", async (req, res) => {
    const access = await accessOf(req);
    const parsed = listingInputSchema.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ message: readable(parsed.error), field: parsed.error.issues[0]?.path?.[0] ?? null });
    const input = parsed.data;
    if (!coversCity(access.cities, input.city)) throw new GrowthError(403, `You can add partners in ${access.cities.join(" and ")}`);
    const me = await store.accountOfLogin(loginOf(req)!, emailOf(req));
    if (!me) throw new GrowthError(401, "Log in again");
    const listing = await store.createListing(input, {
      createdBy: me.id,
      venueSlug: input.kind === "venue" ? await deps.venueSlug(input.name, input.city) : null,
    });
    if (input.kind === "community") await deps.approveCommunity(listing.accountId!);
    res.status(201).json({ id: listing.id, kind: listing.kind, venueId: listing.venueId });
  }));

  app.get("/api/growth/listings/:id", deps.isAuthenticated, handle("loading a page", async (req, res) => {
    const { listing } = await openPage(req);
    res.json({
      id: listing.id, kind: listing.kind, venueId: listing.venueId, name: listing.name, city: listing.city, contactEmail: listing.contactEmail,
      ...(await store.pageFields(listing)),
    });
  }));

  app.put("/api/growth/listings/:id", deps.isAuthenticated, handle("saving a page", async (req, res) => {
    const { access, listing } = await openPage(req);
    if (listing.kind === "venue") throw new GrowthError(400, "Edit a venue in its venue form");
    const parsed = listingInputSchema.safeParse({ ...(req.body ?? {}), kind: listing.kind });
    if (!parsed.success) return res.status(400).json({ message: readable(parsed.error), field: parsed.error.issues[0]?.path?.[0] ?? null });
    if (!coversCity(access.cities, parsed.data.city)) throw new GrowthError(403, `You can add partners in ${access.cities.join(" and ")}`);
    await store.updatePage(listing, parsed.data);
    res.json({ id: listing.id });
  }));

  app.delete("/api/growth/listings/:id", deps.isAuthenticated, handle("removing a page", async (req, res) => {
    const { listing } = await openPage(req);
    await store.removeListing(listing);
    res.json({ message: `${listing.name} is removed.` });
  }));

  // ── Handing a page over ───────────────────────────────────────────────────

  app.post("/api/growth/listings/:id/invite", deps.isAuthenticated, handle("sending an invite", async (req, res) => {
    const { access, listing } = await openPage(req);
    const parsed = handoverEmailSchema.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ message: readable(parsed.error) });
    const { email } = parsed.data;
    const justSent = listing.invitedAt && Date.now() - new Date(listing.invitedAt).getTime() < 60_000;
    if (justSent && listing.contactEmail === email) throw new GrowthError(429, "The link was just sent. Wait a minute before sending it again.");
    const invited = await store.markInvited(listing, email);
    if (!invited) throw new GrowthError(409, "This page has an owner now.");
    await mails.invite({ to: email, page: page(listing), from: access.name ?? listing.setUpBy, url: `${deps.baseUrl(req)}${claimPath(invited.claimToken)}`, at: invited.invitedAt ?? new Date() });
    res.json({ message: `The link is on its way to ${email}.` });
  }));

  app.post("/api/growth/listings/:id/assign", deps.isAuthenticated, handle("assigning a page", async (req, res) => {
    const { access, listing } = await openPage(req);
    const parsed = handoverEmailSchema.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ message: readable(parsed.error) });
    const { email } = parsed.data;
    await refuseGrowthManager(email);
    const owner = await store.accountByEmail(email);
    if (!owner) throw new GrowthError(404, `Nobody has an account with ${email} yet. Send them the link instead.`);
    await finish(listing, owner, { accepted: false });
    await deps.tell({
      userId: owner.id, noticeKey: `listing-assigned:${listing.id}`, kind: "listing",
      title: `${listing.name} is now in your account`, body: `Great set up this ${LISTING_KIND_WORD[listing.kind as ListingKind].toLowerCase()} page for you. Open your dashboard to edit it.`,
      link: LISTING_HOME[listing.kind as ListingKind],
    });
    // The page has moved already: a mail that fails must not say it did not.
    await mails.assigned({ to: email, page: page(listing), from: access.name ?? listing.setUpBy, baseUrl: deps.baseUrl(req) })
      .catch((error) => console.error("[growth] assign mail failed:", error));
    res.json({ message: `${listing.name} now belongs to ${email}.` });
  }));

  /** Their own pages would come with the payouts this role must not have. */
  async function refuseGrowthManager(email: string | null) {
    if (email && await store.managerByEmail(email)) throw new GrowthError(403, "A growth manager can't own a page they set up. Give it to the owner's own account.");
  }

  async function finish(listing: LiveListing, owner: { id: string; email: string | null }, opts: { accepted: boolean; claimToken?: string }) {
    await store.handOver(listing.id, owner, opts);
    if (listing.kind === "promoter") {
      await deps.ensureReferralCode(owner.id).catch((error: unknown) => console.error("[growth] no referral code yet:", error));
    }
  }

  // The link itself. Whoever has it can read what page it is for, and no more.
  app.get("/api/claim/:token", handle("loading a claim link", async (req, res) => {
    const listing = await store.listingByToken(String(req.params.token));
    if (!listing) throw new GrowthError(404, "This link no longer works. Ask the person who sent it for a new one.");
    const mine = !!listing.claimedBy && !!loginOf(req) && (await store.accountOfLogin(loginOf(req)!, emailOf(req)))?.id === listing.claimedBy;
    res.json({
      status: listing.claimedAt ? (mine ? "yours" : "taken") : "open",
      kind: listing.kind, name: listing.name, city: listing.city, photoUrl: listing.photoUrl, setUpBy: listing.setUpBy,
      home: LISTING_HOME[listing.kind as ListingKind],
    });
  }));

  app.post("/api/claim/:token", deps.isAuthenticated, handle("taking a page over", async (req, res) => {
    const listing = await store.listingByToken(String(req.params.token));
    if (!listing) throw new GrowthError(404, "This link no longer works. Ask the person who sent it for a new one.");
    if (listing.claimedAt) throw new GrowthError(409, "This page has already been taken over");
    if (req.body?.acceptTerms !== true) throw new GrowthError(400, "Agree to the terms to take this page over");
    const email = emailOf(req);
    await refuseGrowthManager(email);
    const owner = await store.accountOfLogin(loginOf(req)!, email);
    if (!owner) throw new GrowthError(401, "Log in again");
    await finish(listing, { id: owner.id, email: owner.email ?? email }, { accepted: true, claimToken: listing.claimToken });
    if (listing.createdBy) {
      await deps.tell({
        userId: listing.createdBy, noticeKey: `listing-claimed:${listing.id}`, kind: "listing",
        title: `${listing.name} has its owner`, body: "The page was taken over with your link. The owner manages it from now on.", link: "/growth",
      });
    }
    res.json({ home: LISTING_HOME[listing.kind as ListingKind], name: listing.name });
  }));

  // ── Admin: who is a growth manager ────────────────────────────────────────

  const adminOnly = async (req: any) => {
    if (!(await deps.isAdmin(req))) throw new GrowthError(403, "Admin access required");
  };

  app.get("/api/admin/growth-managers", deps.isAuthenticated, handle("listing growth managers", async (req, res) => {
    await adminOnly(req);
    res.json(await store.listManagers());
  }));

  app.post("/api/admin/growth-managers", deps.isAuthenticated, handle("adding a growth manager", async (req, res) => {
    await adminOnly(req);
    const parsed = growthManagerInputSchema.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ message: readable(parsed.error) });
    if (await store.managerByEmail(parsed.data.email)) throw new GrowthError(409, "This person is already a growth manager. Change their cities in the list.");
    const me = await store.accountOfLogin(loginOf(req)!, emailOf(req));
    const manager = await store.addManager({ ...parsed.data, addedBy: me?.id ?? null });
    const mailed = await mails.welcome({ to: manager.email, name: manager.name, cities: manager.cities, baseUrl: deps.baseUrl(req), managerId: manager.id })
      .then(() => true, (error) => { console.error("[growth] welcome mail failed:", error); return false; });
    res.status(201).json({ id: manager.id, mailed });
  }));

  app.put("/api/admin/growth-managers/:id", deps.isAuthenticated, handle("changing a growth manager", async (req, res) => {
    await adminOnly(req);
    const parsed = growthManagerInputSchema.omit({ email: true }).safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ message: readable(parsed.error) });
    const manager = await store.updateManager(String(req.params.id), parsed.data);
    if (!manager) throw new GrowthError(404, "This growth manager was not found");
    res.json({ id: manager.id });
  }));

  app.delete("/api/admin/growth-managers/:id", deps.isAuthenticated, handle("removing a growth manager", async (req, res) => {
    await adminOnly(req);
    if (!(await store.removeManager(String(req.params.id)))) throw new GrowthError(404, "This growth manager was not found");
    res.json({ message: "Removed. The pages they set up stay." });
  }));
}
