import { beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";

vi.mock("../db", () => ({ db: {} }));
vi.mock("../storage", () => ({ storage: {} }));
vi.mock("../venueRemoval", () => ({ removeVenue: vi.fn() }));
vi.mock("../notifications", () => ({ notificationEventKey: () => "key", renderBaseEmail: () => ({ text: "", html: "" }), sendEmailOnce: vi.fn() }));

import { managesUnclaimedVenue, registerGrowthRoutes } from "../growthManagers";
import { GrowthError } from "../listingHandover";

// Tim, 21 Dec, point 123: "a limited admin role (growth manager), set per
// person and per city, without access to payouts".

const people: Record<string, { id: string; email: string; role: string }> = {
  eva: { id: "eva", email: "eva@x.test", role: "participant" },
  sera: { id: "sera", email: "sera@x.test", role: "participant" },
  owner: { id: "owner", email: "owner@x.test", role: "participant" },
  tim: { id: "tim", email: "tim@x.test", role: "admin" },
};
const page = (over: Record<string, unknown> = {}): any => ({
  id: "l1", kind: "venue", accountId: "managed_1", venueId: "v1", name: "Cafe Noord", city: "Amsterdam", contactEmail: null, claimToken: "tok",
  createdBy: "eva", invitedAt: null, claimedBy: null, claimedAt: null, removedAt: null, photoUrl: null, setUpBy: "Eva", ...over,
});

let listing: any;
let managers: any[];
let store: any;
let mails: any;
let tell: any;
let app: express.Express;

beforeEach(() => {
  listing = page();
  managers = [
    { id: "m1", email: "eva@x.test", name: "Eva", cities: ["Amsterdam"] },
    { id: "m2", email: "sera@x.test", name: "Sera", cities: ["Barcelona"] },
  ];
  store = {
    managerByEmail: vi.fn(async (email: string) => managers.find((row) => row.email === email) ?? null),
    listManagers: vi.fn(async () => managers),
    addManager: vi.fn(async (input: any) => ({ id: "m3", ...input })),
    updateManager: vi.fn(async (id: string, input: any) => (managers.some((row) => row.id === id) ? { id, ...input } : null)),
    removeManager: vi.fn(async (id: string) => managers.find((row) => row.id === id) ?? null),
    accountOfLogin: vi.fn(async (id: string) => people[id] ?? null),
    accountByEmail: vi.fn(async (email: string) => Object.values(people).find((row) => row.email === email) ?? null),
    partners: vi.fn(async (cities: string[]) => [{ key: "venue:v1", city: cities[0] }]),
    listing: vi.fn(async () => listing),
    listingByToken: vi.fn(async (token: string) => (listing && token === listing.claimToken ? listing : null)),
    openListingOfVenue: vi.fn(async () => (listing && !listing.claimedAt ? listing : null)),
    pageFields: vi.fn(async () => ({ bio: "A bio" })),
    createListing: vi.fn(async (input: any) => ({ ...page(), kind: input.kind, venueId: input.kind === "venue" ? "v1" : null })),
    updatePage: vi.fn(), removeListing: vi.fn(),
    markInvited: vi.fn(async (_row: any, email: string) => ({ ...listing, contactEmail: email, invitedAt: new Date() })),
    handOver: vi.fn(async () => listing),
  };
  mails = { invite: vi.fn(async () => {}), assigned: vi.fn(async () => {}), welcome: vi.fn(async () => {}) };
  tell = vi.fn(async () => {});
  app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => {
    const who = people[String(req.headers["x-who"] ?? "")];
    if (who) req.user = { claims: { sub: who.id, email: who.email.toUpperCase() }, id: who.id };
    next();
  });
  registerGrowthRoutes(app, {
    isAuthenticated: (req: any, res: any, next: any) => (req.user ? next() : res.status(401).json({ message: "Unauthorized" })),
    isAdmin: async (req) => people[req.user?.id]?.role === "admin",
    baseUrl: () => "https://great.test",
    venueSlug: async (name) => name.toLowerCase().replace(/\s+/g, "-"),
    approveCommunity: vi.fn(async () => {}),
    ensureReferralCode: vi.fn(async () => {}),
    tell, store, mails,
  });
});

const as = (who: string) => ({
  get: (path: string) => request(app).get(path).set("x-who", who),
  post: (path: string, body: any = {}) => request(app).post(path).set("x-who", who).send(body),
  put: (path: string, body: any = {}) => request(app).put(path).set("x-who", who).send(body),
  del: (path: string) => request(app).delete(path).set("x-who", who),
});

describe("who gets in", () => {
  it("a growth manager sees their own cities, an admin every live city, others nothing", async () => {
    expect((await as("eva").get("/api/growth/partners")).body.cities).toEqual(["Amsterdam"]);
    expect((await as("tim").get("/api/growth/partners")).body.cities).toEqual(["Barcelona", "Amsterdam"]);
    expect((await as("owner").get("/api/growth/partners")).status).toBe(403);
    expect((await request(app).get("/api/growth/partners")).status).toBe(401);
  });

  it("only an admin manages the list of growth managers", async () => {
    for (const who of ["eva", "owner"]) {
      expect((await as(who).get("/api/admin/growth-managers")).status).toBe(403);
      expect((await as(who).post("/api/admin/growth-managers", { email: "x@x.test", cities: ["Amsterdam"] })).status).toBe(403);
      expect((await as(who).put("/api/admin/growth-managers/m1", { cities: ["Barcelona"] })).status).toBe(403);
      expect((await as(who).del("/api/admin/growth-managers/m2")).status).toBe(403);
    }
    expect(store.addManager).not.toHaveBeenCalled();
    expect(store.updateManager).not.toHaveBeenCalled();
    expect(store.removeManager).not.toHaveBeenCalled();
  });

  it("an admin adds someone by email and city, once, and they get a mail", async () => {
    const added = await as("tim").post("/api/admin/growth-managers", { email: " New@X.test ", name: "", cities: ["amsterdam", "Amsterdam"] });
    expect(added.status).toBe(201);
    expect(store.addManager).toHaveBeenCalledWith({ email: "new@x.test", name: null, cities: ["Amsterdam"], addedBy: "tim" });
    expect(mails.welcome).toHaveBeenCalledTimes(1);
    expect((await as("tim").post("/api/admin/growth-managers", { email: "eva@x.test", cities: ["Barcelona"] })).status).toBe(409);
    expect((await as("tim").post("/api/admin/growth-managers", { email: "b@x.test", cities: [] })).status).toBe(400);
  });
});

describe("setting a page up", () => {
  const community = { kind: "community", name: "Noord Runners", city: "Amsterdam", bio: "A run club in Amsterdam Noord.", category: "move" };

  it("works in their own city only", async () => {
    expect((await as("eva").post("/api/growth/listings", { kind: "venue", name: "Cafe", city: "amsterdam" })).status).toBe(201);
    expect((await as("eva").post("/api/growth/listings", { kind: "venue", name: "Cafe", city: "Barcelona" })).status).toBe(403);
    expect((await as("eva").post("/api/growth/listings", { kind: "venue", name: "Cafe", city: "Ubud" })).status).toBe(403);
    expect(store.createListing).toHaveBeenCalledTimes(1);
  });

  it("asks for what the page needs, and never stores a script as a link", async () => {
    expect((await as("eva").post("/api/growth/listings", { ...community, bio: "Short" })).body.field).toBe("bio");
    expect((await as("eva").post("/api/growth/listings", { ...community, category: "nonsense" })).body.field).toBe("category");
    expect((await as("eva").post("/api/growth/listings", { ...community, link: "javascript:alert(1)" })).body.field).toBe("link");
    expect((await as("eva").post("/api/growth/listings", { ...community, kind: "promoter" })).body.field).toBe("promoterType");
    expect((await as("eva").post("/api/growth/listings", { ...community, link: "instagram.com/noord" })).status).toBe(201);
    expect(store.createListing.mock.calls[0][0].link).toBe("https://instagram.com/noord");
  });

  it("stays open to edit until it has an owner, and only in their city", async () => {
    listing = page({ kind: "community", venueId: null });
    expect((await as("eva").put("/api/growth/listings/l1", community)).status).toBe(200);
    expect((await as("eva").put("/api/growth/listings/l1", { ...community, city: "Barcelona" })).status).toBe(403);
    expect((await as("sera").put("/api/growth/listings/l1", { ...community, city: "Barcelona" })).status).toBe(404);
    listing = page({ kind: "community", venueId: null, claimedAt: new Date(), claimedBy: "owner" });
    expect((await as("eva").put("/api/growth/listings/l1", community)).status).toBe(409);
    expect((await as("eva").del("/api/growth/listings/l1")).status).toBe(409);
    expect((await as("eva").post("/api/growth/listings/l1/invite", { email: "a@x.test" })).status).toBe(409);
    expect(store.updatePage).toHaveBeenCalledTimes(1);
    expect(store.removeListing).not.toHaveBeenCalled();
  });

  it("lets them use the venue form for that venue only", async () => {
    const req = (who: string) => ({ user: { claims: { sub: who, email: people[who].email } } });
    expect(await managesUnclaimedVenue(req("eva"), "v1", null, store)).toBe(true);
    expect(await managesUnclaimedVenue(req("eva"), "v1", "Amsterdam", store)).toBe(true);
    expect(await managesUnclaimedVenue(req("eva"), "v1", "Barcelona", store)).toBe(false);
    expect(await managesUnclaimedVenue(req("sera"), "v1", null, store)).toBe(false);
    expect(await managesUnclaimedVenue(req("owner"), "v1", null, store)).toBe(false);
    listing = page({ claimedAt: new Date() });
    expect(await managesUnclaimedVenue(req("eva"), "v1", null, store)).toBe(false);
    store.managerByEmail.mockRejectedValue(new Error("database away"));
    expect(await managesUnclaimedVenue(req("eva"), "v1", null, store)).toBe(false);
  });
});

describe("handing it over", () => {
  it("mails the link, not twice in a minute to the same address", async () => {
    expect((await as("eva").post("/api/growth/listings/l1/invite", { email: "Owner@x.test" })).status).toBe(200);
    expect(mails.invite).toHaveBeenCalledWith(expect.objectContaining({ to: "owner@x.test", from: "Eva", url: "https://great.test/claim/tok" }));
    listing = page({ contactEmail: "owner@x.test", invitedAt: new Date() });
    expect((await as("eva").post("/api/growth/listings/l1/invite", { email: "owner@x.test" })).status).toBe(429);
    expect((await as("eva").post("/api/growth/listings/l1/invite", { email: "other@x.test" })).status).toBe(200);
  });

  it("assigns it to an account that exists, and says so when there is none", async () => {
    expect((await as("eva").post("/api/growth/listings/l1/assign", { email: "nobody@x.test" })).status).toBe(404);
    expect((await as("eva").post("/api/growth/listings/l1/assign", { email: "owner@x.test" })).status).toBe(200);
    expect(store.handOver).toHaveBeenCalledWith("l1", expect.objectContaining({ id: "owner" }), { accepted: false });
    expect(tell).toHaveBeenCalledWith(expect.objectContaining({ userId: "owner" }));
  });

  it("still says it moved when the mail fails afterwards", async () => {
    mails.assigned.mockRejectedValue(new Error("mail down"));
    expect((await as("eva").post("/api/growth/listings/l1/assign", { email: "owner@x.test" })).status).toBe(200);
  });

  it("never gives a page, and its payouts, to a growth manager", async () => {
    expect((await as("eva").post("/api/growth/listings/l1/assign", { email: "eva@x.test" })).status).toBe(403);
    expect((await as("eva").post("/api/growth/listings/l1/assign", { email: "sera@x.test" })).status).toBe(403);
    expect((await as("eva").post("/api/claim/tok", { acceptTerms: true })).status).toBe(403);
    expect(store.handOver).not.toHaveBeenCalled();
  });

  it("lets the owner take it over with the link: log in, agree, once", async () => {
    const seen = await request(app).get("/api/claim/tok");
    expect(seen.body).toEqual({ status: "open", kind: "venue", name: "Cafe Noord", city: "Amsterdam", photoUrl: null, setUpBy: "Eva", home: "/venue-dashboard" });
    expect((await request(app).post("/api/claim/tok").send({ acceptTerms: true })).status).toBe(401);
    expect((await as("owner").post("/api/claim/tok")).status).toBe(400);
    expect((await as("owner").post("/api/claim/wrong", { acceptTerms: true })).status).toBe(404);
    const taken = await as("owner").post("/api/claim/tok", { acceptTerms: true });
    expect(taken.body).toEqual({ home: "/venue-dashboard", name: "Cafe Noord" });
    expect(store.handOver).toHaveBeenCalledWith("l1", { id: "owner", email: "owner@x.test" }, { accepted: true, claimToken: "tok" });
    expect(tell).toHaveBeenCalledWith(expect.objectContaining({ userId: "eva", title: "Cafe Noord has its owner" }));
    listing = page({ claimedAt: new Date(), claimedBy: "owner" });
    expect((await as("owner").get("/api/claim/tok")).body.status).toBe("yours");
    expect((await as("sera").get("/api/claim/tok")).body.status).toBe("taken");
    expect((await as("sera").post("/api/claim/tok", { acceptTerms: true })).status).toBe(409);
  });

  it("passes on why a handover is refused", async () => {
    store.handOver.mockRejectedValue(new GrowthError(409, "This account already has a community page. Use another account for this one."));
    const refused = await as("owner").post("/api/claim/tok", { acceptTerms: true });
    expect(refused.status).toBe(409);
    expect(refused.body.message).toContain("already has a community page");
  });
});
