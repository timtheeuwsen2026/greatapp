import { describe, expect, it } from "vitest";
import { buildProfileMenu } from "./profileMenu";

const keys = (items: Array<{ key: string }>) => items.map((item) => item.key);

// Board U2b, "Profile menu: one menu for everyone". The avatar dropdown and the
// phone menu render this one list, so they can no longer drift apart.
describe("buildProfileMenu", () => {
  it("gives everyone My plans, Promote and Community", () => {
    const menu = buildProfileMenu({ role: "participant" });
    expect(keys(menu.everyone)).toEqual(["plans", "promote", "community", "messages"]);
    expect(keys(menu.account)).toEqual(["account", "tutorials"]);
    expect(menu.roleLabel).toBe("Participant");
  });

  it("gives a participant no role section, so no Collab board or builder", () => {
    const menu = buildProfileMenu({ role: "participant" });
    expect(menu.role).toEqual([]);
  });

  it("gives an organiser the dashboard, deals, the Collab board and Create", () => {
    const menu = buildProfileMenu({ role: "creator" });
    expect(keys(menu.role)).toEqual(["dashboard", "deals", "collab", "create"]);
    expect(menu.role[0].href).toBe("/creator-dashboard");
    expect(menu.roleLabel).toBe("Organiser");
  });

  it("calls the Collab board Match, like the tab bar and the side menus, and opens it", () => {
    const item = buildProfileMenu({ role: "creator" }).role.find((entry) => entry.key === "collab");
    expect(item).toMatchObject({ label: "Match", href: "/match" });
    expect(JSON.stringify(buildProfileMenu({ role: "venue_provider" }))).not.toMatch(/Collab ideas/);
  });

  it("gives a venue its own dashboard and the Collab board", () => {
    const menu = buildProfileMenu({ role: "venue_provider" });
    expect(menu.role.find((item) => item.key === "dashboard")?.href).toBe("/venue");
    expect(keys(menu.role)).toContain("collab");
  });

  it("gives an admin the admin dashboard, on the phone as on a laptop", () => {
    const admin = buildProfileMenu({ role: "admin", isAdmin: true });
    expect(admin.role[0]).toMatchObject({ key: "dashboard", href: "/admin" });
    expect(admin.roleLabel).toBe("Admin");

    // The bootstrap admin can carry another role and still reach /admin.
    const creatorAdmin = buildProfileMenu({ role: "creator", isAdmin: true });
    expect(creatorAdmin.role.map((item) => item.href)).toContain("/admin");
  });

  it("names the role in use with the switch's words", () => {
    expect(buildProfileMenu({ role: "promoter" }).roleLabel).toBe("Promoter");
    expect(buildProfileMenu({ role: "service_provider" }).roleLabel).toBe("Provider");
    expect(buildProfileMenu({ role: "venue_provider" }).roleLabel).toBe("Venue");
    expect(buildProfileMenu({ role: "participant", isAdmin: true }).roleLabel).toBe("Participant · Admin");
  });

  it("shows Partner Home only to an account holding a partner deal", () => {
    expect(keys(buildProfileMenu({ role: "participant" }).everyone)).not.toContain("partner-home");
    const partner = buildProfileMenu({ role: "participant", hasPartnerHome: true, partnerPending: 2 });
    expect(partner.everyone.find((item) => item.key === "partner-home")?.badge).toBe(2);
  });
});
