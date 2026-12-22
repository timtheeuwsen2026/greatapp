import { readFileSync, readdirSync } from "fs";
import path from "path";
import { describe, expect, it } from "vitest";

/**
 * Two admin routes answered anyone who was logged in (one runs the refunds of
 * events that missed their minimum), and /api/seed-profiles anyone at all.
 * A new admin route without an admin check fails here.
 */
const folder = path.resolve(import.meta.dirname, "..");
const ASKS_FOR_ADMIN = /requireAdmin\(|checkIsAdmin\(|isAdmin\(|adminOnly\(|, admin,|if \(!isAdmin|&& !isAdmin/;

function routesOf(file: string) {
  const source = readFileSync(path.join(folder, file), "utf8");
  const starts = Array.from(source.matchAll(/app\.(get|post|put|patch|delete)\(\s*['"`]([^'"`]+)['"`]/g));
  return starts.map((match, index) => ({
    name: `${match[1].toUpperCase()} ${match[2]}`,
    path: match[2],
    code: source.slice(match.index!, starts[index + 1]?.index ?? source.length),
  }));
}

describe("admin routes", () => {
  const routes = readdirSync(folder).filter((file) => file.endsWith(".ts")).flatMap(routesOf);

  it("each ask for an admin", () => {
    const admin = routes.filter((route) => route.path.startsWith("/api/admin/") || route.path === "/api/seed-profiles");
    expect(admin.length).toBeGreaterThan(60);
    expect(admin.filter((route) => !ASKS_FOR_ADMIN.test(route.code)).map((route) => route.name)).toEqual([]);
  });
});
