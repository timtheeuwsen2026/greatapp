import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { B2B_TABS, b2bSwitchLabel, effectiveAppMode } from "./appMode";
import { b2bPlanHref } from "./b2bPlan";

describe("the participant / B2B switch (point 79)", () => {
  it("only gives the B2B tab bar to an account with a business role", () => {
    expect(effectiveAppMode("b2b", ["participant"])).toBe("participant");
    expect(effectiveAppMode("b2b", [])).toBe("participant");
    expect(effectiveAppMode("b2b", null)).toBe("participant");
    expect(effectiveAppMode("b2b", ["participant", "venue_provider"])).toBe("b2b");
    expect(effectiveAppMode("participant", ["participant", "creator"])).toBe("participant");
  });

  it("says As organiser, or the one business role the account has", () => {
    expect(b2bSwitchLabel(["participant", "creator"])).toBe("As organiser");
    expect(b2bSwitchLabel(["participant", "creator", "venue_provider"])).toBe("As organiser");
    expect(b2bSwitchLabel(["participant", "venue_provider"])).toBe("As venue");
    expect(b2bSwitchLabel(["participant", "promoter"])).toBe("As promoter");
    expect(b2bSwitchLabel(["participant", "sponsor"])).toBe("As brand");
    expect(b2bSwitchLabel(["participant", "admin"])).toBe("As organiser");
  });

  it("keeps the site's B2B tabs and the app's b2bTabBar the same", () => {
    const file = path.resolve(__dirname, "../../public/app-config.json");
    const config = JSON.parse(fs.readFileSync(file, "utf8"));
    const items = config.b2bTabBar.items as Array<{ id: string; label: string; url: string }>;
    expect(items.map((item) => [item.id, item.label, item.url])).toEqual(
      B2B_TABS.map((tab) => [tab.id, tab.label, tab.href]),
    );
    expect(items.length).toBeGreaterThanOrEqual(2);
    expect(items.length).toBeLessThanOrEqual(5);
    // Older app builds read only tabBar: it stays the participant tabs.
    expect(config.tabBar.items.map((item: any) => item.label)).toEqual(["Swipe", "Events", "Plan", "Groups", "Rewards"]);
  });

  it("sends the Plan tab to the role's own place until B2B2 is built", () => {
    expect(b2bPlanHref(["participant", "creator"])).toBe("/creator-dashboard?tab=experiences");
    expect(b2bPlanHref(["participant", "venue_provider"])).toBe("/venue-dashboard?tab=schedule");
    expect(b2bPlanHref(["participant", "promoter"])).toBe("/promoter");
  });
});
