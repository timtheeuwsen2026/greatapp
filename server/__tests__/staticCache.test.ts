import { describe, it, expect, beforeAll, afterAll } from "vitest";
import express from "express";
import request from "supertest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { cacheControlFor, serveBuiltClient } from "../staticCache";

// The apps load the live site, so pages must never come from a stale cache
// after a deploy, while fingerprinted bundles can be kept for a long time.
describe("cacheControlFor", () => {
  it("makes pages and the app settings revalidate every time", () => {
    expect(cacheControlFor("/dist/public/index.html")).toBe("no-cache");
    expect(cacheControlFor("/dist/public/app-config.json")).toBe("no-cache");
  });

  it("keeps fingerprinted bundles for a year", () => {
    expect(cacheControlFor("/dist/public/assets/index-BXk2q9aZ.js")).toBe("public, max-age=31536000, immutable");
    expect(cacheControlFor("/dist/public/assets/index-D4_f-1Qa.css")).toBe("public, max-age=31536000, immutable");
  });

  it("leaves other files on the default", () => {
    expect(cacheControlFor("/dist/public/assets/logo.png")).toBeNull();
    expect(cacheControlFor("/dist/public/assets/app.js")).toBeNull();
    expect(cacheControlFor("/dist/public/favicon.ico")).toBeNull();
  });
});

describe("serveBuiltClient", () => {
  let dir: string;
  const app = express();

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "great-static-"));
    fs.mkdirSync(path.join(dir, "assets"));
    fs.writeFileSync(path.join(dir, "index.html"), "<!doctype html><div id=root></div>");
    fs.writeFileSync(path.join(dir, "app-config.json"), "{}");
    fs.writeFileSync(path.join(dir, "assets", "index-BXk2q9aZ.js"), "console.log(1)");
    serveBuiltClient(app, dir);
  });

  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("serves app routes such as /experiences as a page that is always checked", async () => {
    const res = await request(app).get("/experiences");
    expect(res.status).toBe(200);
    expect(res.text).toContain("root");
    expect(res.headers["cache-control"]).toBe("no-cache");
  });

  it("serves / and app-config.json uncached", async () => {
    expect((await request(app).get("/")).headers["cache-control"]).toBe("no-cache");
    expect((await request(app).get("/app-config.json")).headers["cache-control"]).toBe("no-cache");
  });

  it("serves bundles as immutable", async () => {
    const res = await request(app).get("/assets/index-BXk2q9aZ.js");
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
  });
});
