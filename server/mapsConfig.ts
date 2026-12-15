import type { Express } from "express";

/**
 * The Google Maps browser key, read when the page asks for it rather than
 * baked into the build (Tim, 15 Dec: the idea builder's Where uses the same
 * Google map and search as the event builder).
 *
 * A key added on Railway as GOOGLE_MAPS_BROWSER_KEY works on the next page load,
 * with no rebuild. VITE_GOOGLE_MAPS_API_KEY is read too, for an environment
 * that already has it. The name is its own on purpose: a server-side key kept
 * under another name (for example GOOGLE_MAPS_API_KEY) is never sent here,
 * because whatever this returns is visible to every visitor. A browser Maps key is public by nature: it is sent to
 * Google from every visitor's browser and is protected by its referrer
 * restriction in the Google Cloud console, not by being hidden.
 *
 * No key: { googleMapsKey: null }, and the place finder stays on
 * OpenStreetMap.
 */
export function mapsConfig(env: NodeJS.ProcessEnv = process.env) {
  const key = String(env.GOOGLE_MAPS_BROWSER_KEY || env.VITE_GOOGLE_MAPS_API_KEY || "").trim();
  return { googleMapsKey: key || null };
}

export function registerMapsConfigRoutes(app: Express) {
  app.get("/api/public/maps-config", (_req, res) => {
    // Short, so a key set or changed on Railway reaches visitors within minutes.
    res.set("Cache-Control", "public, max-age=300");
    res.json(mapsConfig());
  });
}
