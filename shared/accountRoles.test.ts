import { describe, expect, it } from "vitest";
import { accountRoles, hasBusinessRole } from "./accountRoles";

describe("account roles for the app (point 79)", () => {
  it("is always a participant", () => {
    expect(accountRoles({ role: "participant" })).toEqual(["participant"]);
    expect(accountRoles({})).toEqual(["participant"]);
    expect(hasBusinessRole(["participant"])).toBe(false);
  });

  it("adds the role in use and every role the account holds, once and in order", () => {
    expect(accountRoles({ role: "venue_provider", hasCreatorProfile: true, ownsVenue: true, hasPromoterProfile: true }))
      .toEqual(["participant", "creator", "venue_provider", "promoter"]);
    expect(accountRoles({ role: "participant", hasSponsorProfile: true, isAdmin: true })).toEqual(["participant", "sponsor", "admin"]);
    expect(hasBusinessRole(["participant", "creator"])).toBe(true);
  });

  it("ignores an unknown role value", () => {
    expect(accountRoles({ role: "wizard" })).toEqual(["participant"]);
  });
});
