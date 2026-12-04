import type { Express } from "express";

/**
 * Universal links (iOS) and App Links (Android): with these two files served,
 * a greatexperiences.ai link tapped in Mail, Messages, WhatsApp or a push
 * opens the Great app instead of the browser (when the app is installed).
 *
 * They have to be explicit routes: express.static skips dot-folders such as
 * /.well-known, so without these the SPA fallback would answer with index.html
 * and both platforms would reject it. Apple doesn't follow redirects either,
 * so this must answer on greatexperiences.ai and www.greatexperiences.ai.
 *
 * Values can be overridden on Railway without a code change:
 *   APPLE_TEAM_ID                 10-character Apple Team ID
 *   ANDROID_CERT_SHA256           comma-separated SHA-256 fingerprints
 *                                 (Play App Signing keys + upload key)
 */
const APP_ID = "ai.greatexperiences.app";
// The iPhone app ships as an update of the App Store app "Great App AI", so it
// keeps that app's bundle ID. Android stays ai.greatexperiences.app.
const IOS_APP_IDS = ["com.great.lifestyle", APP_ID];
// Great Amstel BV's Apple Developer team.
const APPLE_TEAM_ID = process.env.APPLE_TEAM_ID || "T7ZU7KYG7W";
// Google Play's app signing keys (Play Console → App signing): the original key,
// which Play's own Digital Asset Links snippet lists, and the classical half of
// the quantum-ready key. Then the upload key, which signs the tester builds
// from Firebase App Distribution.
const ANDROID_CERT_SHA256 = (
  process.env.ANDROID_CERT_SHA256 ||
  [
    "2A:AB:F2:D2:B6:70:1B:87:76:5E:54:13:A5:D2:B4:48:F2:8D:95:CB:88:F8:C5:94:E2:49:A3:0E:0D:97:D5:48",
    "0E:95:AD:C8:CD:92:37:8D:B3:F1:2E:A3:AA:62:5F:3E:65:D4:27:8D:32:DD:19:CC:F3:4D:B1:F3:80:1F:70:09",
    "DA:54:6B:D2:67:11:8A:4F:7C:0D:A6:10:60:21:A6:53:4F:58:81:5D:D2:2B:54:69:17:FF:68:DD:02:4B:F2:7C",
  ].join(",")
)
  .split(",")
  .map((value) => value.trim().toUpperCase())
  .filter(Boolean);

// Pages that stay on the web even when the app is installed: the API, and the
// creator, venue, partner and admin tools, which aren't part of the app.
const WEB_ONLY_PATHS = [
  "/api/*",
  "/admin*",
  "/creator*",
  "/create-experience*",
  "/venue*",
  "/partner*",
  "/promoter/*",
  "/service*",
  "/event-builder*",
  "/journey-builder*",
  "/deal-rooms*",
  "/email-preferences*",
  "/unsubscribe*",
];

export function registerAppLinkRoutes(app: Express) {
  app.get("/.well-known/apple-app-site-association", (_req, res) => {
    if (!APPLE_TEAM_ID) return res.status(404).type("text/plain").send("Not configured");
    const appIds = IOS_APP_IDS.map((id) => `${APPLE_TEAM_ID}.${id}`);
    res.set("Cache-Control", "public, max-age=3600");
    res.type("application/json").send(
      JSON.stringify({
        applinks: {
          details: [
            {
              appIDs: appIds,
              components: [
                ...WEB_ONLY_PATHS.map((path) => ({ "/": path, exclude: true })),
                { "/": "/*" },
              ],
            },
          ],
        },
        webcredentials: { apps: appIds },
      }),
    );
  });

  app.get("/.well-known/assetlinks.json", (_req, res) => {
    if (!ANDROID_CERT_SHA256.length) return res.status(404).type("text/plain").send("Not configured");
    res.set("Cache-Control", "public, max-age=3600");
    res.type("application/json").send(
      JSON.stringify([
        {
          relation: ["delegate_permission/common.handle_all_urls"],
          target: { namespace: "android_app", package_name: APP_ID, sha256_cert_fingerprints: ANDROID_CERT_SHA256 },
        },
      ]),
    );
  });
}
