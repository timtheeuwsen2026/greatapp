import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  APP_MODE_EVENT,
  APP_MODE_KEY,
  APP_ROLE_KEY,
  B2B_TABS,
  PROMOTER_TABS,
  b2bSwitchLabel,
  effectiveAppMode,
  firstLoginMode,
  modeLabel,
  resetAppModeCache,
  resolveAppMode,
  shellTabSet,
  storeAppMode,
  switchRoles,
  tabSetFor,
  tellShellAppMode,
} from "./appMode";
import { b2bPlanHref } from "./b2bPlan";

const config = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../public/app-config.json"), "utf8"));

describe("the role switch (points 79 and 91, board U2b)", () => {
  it("offers one option per business role, and nothing to a participant", () => {
    expect(switchRoles(["participant"])).toEqual([]);
    expect(switchRoles([])).toEqual([]);
    expect(switchRoles(null)).toEqual([]);
    // Bandidos: an organiser and a venue.
    expect(switchRoles(["participant", "creator", "venue_provider"])).toEqual(["creator", "venue_provider"]);
    expect(switchRoles(["participant", "venue_provider"])).toEqual(["venue_provider"]);
    expect(switchRoles(["participant", "promoter", "sponsor"])).toEqual(["promoter", "sponsor"]);
    // Admin only on its own: an admin who organises reads "As organiser".
    expect(switchRoles(["participant", "creator", "admin"])).toEqual(["creator"]);
    expect(switchRoles(["participant", "admin"])).toEqual(["admin"]);
  });

  it("labels each option with the role itself", () => {
    expect(modeLabel("participant")).toBe("As participant");
    expect(modeLabel("creator")).toBe("As organiser");
    expect(modeLabel("venue_provider")).toBe("As venue");
    expect(modeLabel("promoter")).toBe("As promoter");
    expect(modeLabel("sponsor")).toBe("As brand");
    expect(b2bSwitchLabel(["participant", "venue_provider"])).toBe("As venue");
    expect(b2bSwitchLabel(["participant", "creator", "venue_provider"])).toBe("As organiser");
  });

  it("gives a promoter its own light tab set, every other business role the B2B tabs", () => {
    expect(tabSetFor("participant")).toBe("participant");
    expect(tabSetFor("creator")).toBe("b2b");
    expect(tabSetFor("venue_provider")).toBe("b2b");
    expect(tabSetFor("promoter")).toBe("promoter");
    expect(tabSetFor("sponsor")).toBe("b2b");
  });

  it("opens the first login in the role the account signed up with", () => {
    const bandidos = ["participant", "creator", "venue_provider"];
    expect(firstLoginMode(bandidos, "venue_provider", "creator")).toBe("venue_provider");
    expect(firstLoginMode(bandidos, null, "creator")).toBe("creator");
    expect(firstLoginMode(bandidos, "participant", "participant")).toBe("participant");
    // A sign-up role the account no longer holds is not used.
    expect(firstLoginMode(["participant"], "venue_provider", "venue_provider")).toBe("participant");
  });

  it("opens in the mode used last, while the account still has that role", () => {
    const bandidos = ["participant", "creator", "venue_provider"];
    expect(resolveAppMode({ role: "venue_provider" }, bandidos, "creator")).toBe("venue_provider");
    expect(resolveAppMode({ role: "participant" }, bandidos, "creator")).toBe("participant");
    expect(resolveAppMode({}, bandidos, "venue_provider")).toBe("venue_provider");
    // A role that is gone: never a business tab bar for a participant.
    expect(resolveAppMode({ role: "venue_provider" }, ["participant"], "participant")).toBe("participant");
    // "b2b" kept by a build before point 91: the first-login role, else the first business role.
    expect(resolveAppMode({ tabSet: "b2b" }, bandidos, "venue_provider")).toBe("venue_provider");
    expect(resolveAppMode({ tabSet: "b2b" }, bandidos, "participant")).toBe("creator");
    expect(resolveAppMode({ tabSet: "b2b" }, ["participant"], "participant")).toBe("participant");
    // The old helper still answers the same for old callers.
    expect(effectiveAppMode("b2b", ["participant"])).toBe("participant");
    expect(effectiveAppMode("participant", ["participant", "creator"])).toBe("participant");
  });

  it("keeps the site's tabs and the app's tab bars the same", () => {
    const b2b = config.b2bTabBar.items as Array<{ id: string; label: string; url: string }>;
    expect(b2b.map((item) => [item.id, item.label, item.url])).toEqual(B2B_TABS.map((tab) => [tab.id, tab.label, tab.href]));
    const promoter = config.promoterTabBar.items as Array<{ id: string; label: string; url: string }>;
    expect(promoter.map((item) => [item.id, item.label, item.url])).toEqual(PROMOTER_TABS.map((tab) => [tab.id, tab.label, tab.href]));
    for (const items of [b2b, promoter]) {
      expect(items.length).toBeGreaterThanOrEqual(2);
      expect(items.length).toBeLessThanOrEqual(5);
    }
    // Deals is the one Deals page everywhere.
    expect(b2b.find((item) => item.id === "deals")!.url).toBe("/deals");
    expect(promoter.find((item) => item.id === "deals")!.url).toBe("/deals");
    // Older app builds read only tabBar: it stays the participant tabs (owned elsewhere).
    expect(Array.isArray(config.tabBar.items)).toBe(true);
  });

  it("sends the Plan tab to the place of the role in use", () => {
    expect(b2bPlanHref(["participant", "creator"])).toBe("/creator-dashboard?tab=experiences");
    expect(b2bPlanHref(["participant", "venue_provider"])).toBe("/venue-dashboard?tab=schedule");
    expect(b2bPlanHref(["participant", "promoter"])).toBe("/promoter");
    expect(b2bPlanHref(["participant", "creator", "venue_provider"], "venue_provider")).toBe("/venue-dashboard?tab=schedule");
    expect(b2bPlanHref(["participant", "creator", "venue_provider"], "creator")).toBe("/creator-dashboard?tab=experiences");
  });
});

describe("telling the native shell", () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetAppModeCache();
  });
  afterEach(() => {
    delete (window as any).AppForge;
  });

  it("asks an old build for b2b when it does not know the promoter tab bar", () => {
    const setTabBar = vi.fn();
    (window as any).AppForge = { native: true, setTabBar };
    expect(shellTabSet("promoter")).toBe("b2b");
    tellShellAppMode("promoter");
    expect(setTabBar).toHaveBeenCalledWith("b2b");
    expect(window.localStorage.getItem(APP_MODE_KEY)).toBe("b2b");
  });

  it("asks a new build for promoter, and says which role in the event", () => {
    const setTabBar = vi.fn();
    (window as any).AppForge = { native: true, setTabBar, tabBarModes: () => ["participant", "b2b", "promoter"] };
    const events: any[] = [];
    const listener = (event: Event) => events.push((event as CustomEvent).detail);
    window.addEventListener(APP_MODE_EVENT, listener);
    tellShellAppMode("promoter");
    tellShellAppMode("venue_provider");
    window.removeEventListener(APP_MODE_EVENT, listener);
    expect(setTabBar.mock.calls.map((call) => call[0])).toEqual(["promoter", "b2b"]);
    expect(events).toEqual([{ mode: "promoter", role: "promoter" }, { mode: "b2b", role: "venue_provider" }]);
  });

  it("remembers the role and the tab set on this device", () => {
    storeAppMode("venue_provider");
    expect(window.localStorage.getItem(APP_ROLE_KEY)).toBe("venue_provider");
    expect(window.localStorage.getItem(APP_MODE_KEY)).toBe("b2b");
    storeAppMode("participant");
    expect(window.localStorage.getItem(APP_MODE_KEY)).toBe("participant");
  });
});
