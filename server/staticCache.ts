import express, { type Express } from "express";
import type { ServerResponse } from "http";
import path from "path";

/**
 * How long phones and browsers may keep the website's own files.
 *
 * - Pages (index.html, which every route falls back to) and app-config.json:
 *   "no-cache". The iOS and Android apps and browsers check with the server
 *   every time (a quick 304 when nothing changed), so after a deploy nobody is
 *   shown the old version of a page such as /experiences.
 * - Vite's fingerprinted bundles (/assets/name-HASH.js or .css): kept for a
 *   year, because every new build gets new file names.
 * - Anything else keeps Express's default (revalidate each time).
 */
const HASHED_BUNDLE = /[\\/]assets[\\/][^\\/]+-[A-Za-z0-9_-]{8}\.(?:js|css)$/;

export function cacheControlFor(filePath: string): string | null {
  const name = path.basename(filePath);
  if (name.endsWith(".html") || name === "app-config.json") return "no-cache";
  if (HASHED_BUNDLE.test(filePath)) return "public, max-age=31536000, immutable";
  return null;
}

function setCacheHeaders(res: ServerResponse, filePath: string) {
  const value = cacheControlFor(filePath);
  if (value) res.setHeader("Cache-Control", value);
}

/** Serves the built client, with index.html for every other route. */
export function serveBuiltClient(app: Express, distPath: string) {
  app.use(express.static(distPath, { setHeaders: setCacheHeaders }));

  // fall through to index.html if the file doesn't exist
  app.use("*", (_req, res) => {
    res.setHeader("Cache-Control", "no-cache");
    res.sendFile(path.resolve(distPath, "index.html"));
  });
}
