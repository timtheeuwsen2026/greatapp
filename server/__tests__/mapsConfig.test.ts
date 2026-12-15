import { describe, it, expect, afterEach } from "vitest";
import express from "express";
import request from "supertest";
import { mapsConfig, registerMapsConfigRoutes } from "../mapsConfig";

// The Google Maps browser key is read when the page asks (Tim, 15 Dec), so a
// key set on Railway works without a rebuild.
describe("GET /api/public/maps-config", () => {
  const saved = { plain: process.env.GOOGLE_MAPS_BROWSER_KEY, vite: process.env.VITE_GOOGLE_MAPS_API_KEY };
  afterEach(() => {
    if (saved.plain === undefined) delete process.env.GOOGLE_MAPS_BROWSER_KEY;
    else process.env.GOOGLE_MAPS_BROWSER_KEY = saved.plain;
    if (saved.vite === undefined) delete process.env.VITE_GOOGLE_MAPS_API_KEY;
    else process.env.VITE_GOOGLE_MAPS_API_KEY = saved.vite;
  });

  const app = express();
  registerMapsConfigRoutes(app);

  it("answers null when the server has no key, so the finder stays on OpenStreetMap", async () => {
    delete process.env.GOOGLE_MAPS_BROWSER_KEY;
    delete process.env.VITE_GOOGLE_MAPS_API_KEY;
    const res = await request(app).get("/api/public/maps-config");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ googleMapsKey: null });
  });

  it("reads GOOGLE_MAPS_BROWSER_KEY at request time, without a restart or rebuild", async () => {
    delete process.env.VITE_GOOGLE_MAPS_API_KEY;
    process.env.GOOGLE_MAPS_BROWSER_KEY = "test-browser-key";
    const res = await request(app).get("/api/public/maps-config");
    expect(res.body).toEqual({ googleMapsKey: "test-browser-key" });
    // Short-lived, so a changed key reaches visitors within minutes.
    expect(res.headers["cache-control"]).toBe("public, max-age=300");
  });

  it("falls back to VITE_GOOGLE_MAPS_API_KEY, and prefers GOOGLE_MAPS_BROWSER_KEY when both are set", () => {
    expect(mapsConfig({ VITE_GOOGLE_MAPS_API_KEY: "vite-key" } as any)).toEqual({ googleMapsKey: "vite-key" });
    expect(mapsConfig({ GOOGLE_MAPS_BROWSER_KEY: "plain-key", VITE_GOOGLE_MAPS_API_KEY: "vite-key" } as any)).toEqual({ googleMapsKey: "plain-key" });
    expect(mapsConfig({ GOOGLE_MAPS_BROWSER_KEY: "   " } as any)).toEqual({ googleMapsKey: null });
  });
});
