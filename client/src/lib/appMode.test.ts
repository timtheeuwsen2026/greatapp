import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  APP_MODE_EVENT,
  APP_MODE_KEY,
  APP_ROLE_KEY,
  B2B_TABS,
  PROMOTER_TABS,
  appStartRedirect,
  b2bSwitchLabel,
  effectiveAppMode,
  firstLoginMode,
  modeLabel,
  resetAppModeCache,
  resolveAppMode,
  roleName,
  roleNames,
  shellTabSet,
  signInHome,
  storeAppMode,
  switchRoles,
  tabSetFor,
  tellShellAppMode,
  userDashboardRedirect,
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
    // "b2b" kept by a build before point 91: the first business role, organiser first.
    expect(resolveAppMode({ tabSet: "b2b" }, bandidos, "venue_provider")).toBe("creator");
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

describe("the switch never changes by itself (Tim, 13 and 14 Dec)", () => {
  const bandidos = ["participant", "creator", "venue_provider"];

  it("never opens an organiser as a venue because of the role column", () => {
    // The column says venue_provider (a claimed venue invite rewrites it).
    expect(firstLoginMode(bandidos, null, "venue_provider")).toBe("creator");
    expect(firstLoginMode(bandidos, undefined, "venue_provider")).toBe("creator");
    expect(firstLoginMode(bandidos, "creator", "venue_provider")).toBe("creator");
    expect(firstLoginMode(bandidos, "participant", "venue_provider")).toBe("participant");
    expect(firstLoginMode(bandidos, null, "participant")).toBe("participant");
    // A venue-only account still opens as a venue.
    expect(firstLoginMode(["participant", "venue_provider"], null, "venue_provider")).toBe("venue_provider");
  });

  it("falls back to the first business role, never to the role column, when the stored role is gone", () => {
    expect(resolveAppMode({ role: "promoter" }, bandidos, "venue_provider")).toBe("creator");
    expect(resolveAppMode({ role: "sponsor" }, ["participant", "venue_provider"], "participant")).toBe("venue_provider");
    expect(resolveAppMode({ role: "creator" }, ["participant"], "participant")).toBe("participant");
    expect(resolveAppMode({ role: "nonsense" }, bandidos, "venue_provider")).toBe("creator");
  });

  it("keeps the stored choice while the account loads", () => {
    expect(resolveAppMode({ role: "creator", tabSet: "b2b" }, null, "participant")).toBe("creator");
    expect(resolveAppMode({ role: "venue_provider" }, undefined, "participant")).toBe("venue_provider");
    expect(resolveAppMode({ role: "participant" }, null, "creator")).toBe("participant");
    expect(resolveAppMode({ role: "nonsense" }, null, "participant")).toBe("participant");
    expect(resolveAppMode({}, null, "participant")).toBe("participant");
  });

  it("keeps the choice across reloads whatever the account row says", () => {
    window.localStorage.clear();
    resetAppModeCache();
    storeAppMode("creator");
    for (let reload = 0; reload < 5; reload++) {
      resetAppModeCache();
      expect(signInHome({ roles: bandidos, role: "venue_provider", signupRole: "venue_provider" })).toBe("/business");
      expect(resolveAppMode({ role: window.localStorage.getItem(APP_ROLE_KEY), tabSet: window.localStorage.getItem(APP_MODE_KEY) }, bandidos, "venue_provider")).toBe("creator");
    }
    storeAppMode("participant");
    resetAppModeCache();
    expect(signInHome({ roles: bandidos, role: "creator" })).toBe("/");
    window.localStorage.clear();
    resetAppModeCache();
  });

  it("signs in to the home of the mode in use, the first-login mode when nothing is stored", () => {
    window.localStorage.clear();
    resetAppModeCache();
    expect(signInHome({ roles: bandidos, role: "venue_provider", signupRole: null })).toBe("/business");
    expect(signInHome({ roles: ["participant", "promoter"], role: "promoter", signupRole: "promoter" })).toBe("/promoter");
    expect(signInHome({ roles: ["participant"], role: "participant" })).toBe("/");
    expect(signInHome(null)).toBe("/");
  });

  it("sends /user-dashboard to the home of the mode in use, Plan for a participant", () => {
    expect(userDashboardRedirect("", "participant")).toBe("/plan");
    expect(userDashboardRedirect("", "creator")).toBe("/business");
    expect(userDashboardRedirect("?tab=overview", "venue_provider")).toBe("/business");
    expect(userDashboardRedirect("", "promoter")).toBe("/promoter");
    // The role-application emails link to My Gigs: it stays.
    expect(userDashboardRedirect("?tab=my-gigs", "creator")).toBeNull();
  });

  it("opens the B2B Home, not the Swipe cards, under the app's B2B tab bar", () => {
    expect(appStartRedirect("/", "creator", true)).toBe("/business");
    expect(appStartRedirect("/", "venue_provider", true)).toBe("/business");
    expect(appStartRedirect("/", "promoter", true)).toBe("/promoter");
    expect(appStartRedirect("/", "participant", true)).toBeNull();
    expect(appStartRedirect("/business", "creator", true)).toBeNull();
    // In a browser "/" stays Swipe.
    expect(appStartRedirect("/", "creator", false)).toBeNull();
  });
});

describe("one name per role, everywhere (Tim, 14 Dec)", () => {
  it("uses the switch's words without 'As'", () => {
    expect(roleName("participant")).toBe("Participant");
    expect(roleName("creator")).toBe("Organiser");
    expect(roleName("venue_provider")).toBe("Venue");
    expect(roleName("promoter")).toBe("Promoter");
    expect(roleName("sponsor")).toBe("Brand");
    expect(roleName("service_provider")).toBe("Provider");
    expect(roleName("admin")).toBe("Admin");
    expect(roleName(null)).toBe("Participant");
    for (const role of ["participant", "creator", "venue_provider", "promoter", "sponsor", "service_provider"] as const) {
      expect(modeLabel(role)).toBe(`As ${roleName(role).toLowerCase()}`);
    }
  });

  it("lists the account's roles in the switch's order", () => {
    expect(roleNames(["venue_provider", "participant", "creator"])).toEqual(["Participant", "Organiser", "Venue"]);
    expect(roleNames(["participant"])).toEqual(["Participant"]);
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

  it("tells the shell once per page and mode, not again for the same answer", () => {
    const setTabBar = vi.fn();
    (window as any).AppForge = { native: true, setTabBar };
    tellShellAppMode("creator");
    tellShellAppMode("creator");
    tellShellAppMode("venue_provider");
    tellShellAppMode("venue_provider");
    expect(setTabBar.mock.calls.map((call) => call[0])).toEqual(["b2b", "b2b"]);
    tellShellAppMode("participant");
    expect(setTabBar).toHaveBeenLastCalledWith("participant");
  });

  it("remembers the role and the tab set on this device", () => {
    storeAppMode("venue_provider");
    expect(window.localStorage.getItem(APP_ROLE_KEY)).toBe("venue_provider");
    expect(window.localStorage.getItem(APP_MODE_KEY)).toBe("b2b");
    storeAppMode("participant");
    expect(window.localStorage.getItem(APP_MODE_KEY)).toBe("participant");
  });
});
