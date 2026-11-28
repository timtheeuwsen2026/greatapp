import { describe, it, expect, vi, beforeEach } from "vitest";
import express from "express";
import request from "supertest";
import { registerPushRoutes, pushAudienceSchema, pushContentSchema, tokenSchema } from "../pushRoutes";

vi.mock("../db", () => ({ db: {} }));
vi.mock("../storage", () => ({ storage: {} }));
vi.mock("../supabaseAuth", () => ({
  isAuthenticated: (req: any, _res: any, next: any) => {
    req.user = { claims: { sub: "user-1", email: "tim@example.com" } };
    next();
  },
}));


describe("push validation", () => {
  it("knows the four audiences", () => {
    expect(pushAudienceSchema.safeParse({ audience: "member", email: " Tim@Example.com " }).data).toEqual({ audience: "member", email: "tim@example.com" });
    expect(pushAudienceSchema.safeParse({ audience: "city", city: "Barcelona" }).success).toBe(true);
    expect(pushAudienceSchema.safeParse({ audience: "interest", interest: "Yoga" }).success).toBe(true);
    expect(pushAudienceSchema.safeParse({ audience: "everyone" }).success).toBe(true);
    expect(pushAudienceSchema.safeParse({ audience: "member", email: "nope" }).success).toBe(false);
    expect(pushAudienceSchema.safeParse({ audience: "city" }).success).toBe(false);
  });

  it("keeps links on the site", () => {
    expect(pushContentSchema.safeParse({ title: "T", body: "B", link: "/experiences" }).success).toBe(true);
    expect(pushContentSchema.safeParse({ title: "T", body: "B", link: "" }).success).toBe(true);
    expect(pushContentSchema.safeParse({ title: "T", body: "B", link: "https://evil.example" }).success).toBe(false);
    expect(pushContentSchema.safeParse({ title: "T", body: "B", link: "//evil.example" }).success).toBe(false);
    expect(pushContentSchema.safeParse({ title: "", body: "B" }).success).toBe(false);
    expect(pushContentSchema.safeParse({ title: "T", body: "x".repeat(241) }).success).toBe(false);
  });

  it("accepts app tokens only from iOS and Android", () => {
    expect(tokenSchema.safeParse({ token: "f".repeat(152), platform: "android" }).success).toBe(true);
    expect(tokenSchema.safeParse({ token: "f".repeat(152), platform: "web" }).success).toBe(false);
    expect(tokenSchema.safeParse({ token: "short", platform: "ios" }).success).toBe(false);
  });
});

describe("push routes", () => {
  let isAdmin = false;
  const app = express();
  app.use(express.json());
  registerPushRoutes(app, { isAdmin: async () => isAdmin });

  beforeEach(() => {
    isAdmin = false;
    delete process.env.FIREBASE_SERVICE_ACCOUNT;
    delete process.env.FIREBASE_SERVICE_ACCOUNT_BASE64;
  });

  it("keeps the admin endpoints to admins", async () => {
    expect((await request(app).get("/api/admin/push/options")).status).toBe(403);
    expect((await request(app).post("/api/admin/push/send").send({ audience: "everyone", title: "T", body: "B" })).status).toBe(403);
  });

  it("says plainly when the server isn't set up to send", async () => {
    isAdmin = true;
    const res = await request(app).post("/api/admin/push/send").send({ audience: "everyone", title: "T", body: "B" });
    expect(res.status).toBe(503);
    expect(res.body.message).toContain("FIREBASE_SERVICE_ACCOUNT");
  });

  it("rejects an incomplete send before touching anything", async () => {
    isAdmin = true;
    expect((await request(app).post("/api/admin/push/send").send({ audience: "city", title: "T", body: "B" })).status).toBe(400);
    expect((await request(app).post("/api/admin/push/send").send({ audience: "everyone", title: "", body: "B" })).status).toBe(400);
  });

  it("rejects a bad token", async () => {
    expect((await request(app).post("/api/push/token").send({ token: "x", platform: "ios" })).status).toBe(400);
    expect((await request(app).post("/api/push/token/forget").send({})).status).toBe(400);
  });
});
