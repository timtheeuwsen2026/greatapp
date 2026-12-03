import { describe, it, expect } from "vitest";
import express from "express";
import request from "supertest";
import { registerAppLinkRoutes } from "../appLinks";

describe("apple-app-site-association", () => {
  const app = express();
  registerAppLinkRoutes(app);

  it("lists the iPhone app under Great App AI's bundle ID and the earlier one", async () => {
    const res = await request(app).get("/.well-known/apple-app-site-association");
    expect(res.status).toBe(200);
    const body = JSON.parse(res.text);
    expect(body.applinks.details[0].appIDs).toEqual(["T7ZU7KYG7W.com.great.lifestyle", "T7ZU7KYG7W.ai.greatexperiences.app"]);
    expect(body.webcredentials.apps).toEqual(["T7ZU7KYG7W.com.great.lifestyle", "T7ZU7KYG7W.ai.greatexperiences.app"]);
  });

  it("keeps Android on ai.greatexperiences.app", async () => {
    const res = await request(app).get("/.well-known/assetlinks.json");
    expect(JSON.parse(res.text)[0].target.package_name).toBe("ai.greatexperiences.app");
  });

  it("trusts both Play app signing keys and the upload key", async () => {
    const res = await request(app).get("/.well-known/assetlinks.json");
    expect(JSON.parse(res.text)[0].target.sha256_cert_fingerprints).toEqual([
      "2A:AB:F2:D2:B6:70:1B:87:76:5E:54:13:A5:D2:B4:48:F2:8D:95:CB:88:F8:C5:94:E2:49:A3:0E:0D:97:D5:48",
      "0E:95:AD:C8:CD:92:37:8D:B3:F1:2E:A3:AA:62:5F:3E:65:D4:27:8D:32:DD:19:CC:F3:4D:B1:F3:80:1F:70:09",
      "DA:54:6B:D2:67:11:8A:4F:7C:0D:A6:10:60:21:A6:53:4F:58:81:5D:D2:2B:54:69:17:FF:68:DD:02:4B:F2:7C",
    ]);
  });
});
