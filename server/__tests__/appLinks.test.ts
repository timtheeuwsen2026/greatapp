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
});
