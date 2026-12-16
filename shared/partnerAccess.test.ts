import { describe, it, expect } from "vitest";
import { canHostEvents, hasPaidTickets, partnerAccessRole, resolvePartnerAccess, shouldAutoApproveCreator } from "./partnerAccess";

/**
 * The gap Tim flagged: switching an account's role was the whole check, so a
 * participant could flip to Creator and read the deal-type builder, the revenue
 * calculator and the Partners tab without having onboarded at all.
 */
describe("resolvePartnerAccess", () => {
  it("does not open the tooling on role selection alone", () => {
    const access = resolvePartnerAccess({ role: "creator", creatorProfile: null });
    expect(access.canUseTooling).toBe(false);
    expect(access.state).toBe("onboarding");
    expect(access.onboardingHref).toBe("/creator/profile-setup");
  });

  it("still holds a completed creator profile until an admin approves it", () => {
    const access = resolvePartnerAccess({
      role: "creator",
      creatorProfile: { completed: true, approved: false },
    });
    expect(access.canUseTooling).toBe(false);
    expect(access.state).toBe("pending_review");
    // Nowhere to send them: waiting is the whole state.
    expect(access.onboardingHref).toBeNull();
  });

  it("opens the tooling for an approved creator", () => {
    const access = resolvePartnerAccess({
      role: "creator",
      creatorProfile: { completed: true, approved: true },
    });
    expect(access).toMatchObject({ state: "approved", canUseTooling: true });
  });

  it("sends a venue with nothing listed into the listing flow", () => {
    const access = resolvePartnerAccess({ role: "venue_provider", venues: [] });
    expect(access.canUseTooling).toBe(false);
    expect(access.onboardingHref).toBe("/venues/new");
  });

  it("treats a venue draft as not yet submitted", () => {
    const access = resolvePartnerAccess({
      role: "venue_provider",
      venues: [{ status: "draft" }],
    });
    expect(access.state).toBe("onboarding");
    expect(access.canUseTooling).toBe(false);
  });

  it("holds a submitted venue at review, and opens on approval", () => {
    expect(resolvePartnerAccess({
      role: "venue_provider",
      venues: [{ status: "pending" }],
    })).toMatchObject({ state: "pending_review", canUseTooling: false });

    expect(resolvePartnerAccess({
      role: "venue_provider",
      venues: [{ status: "draft" }, { status: "approved" }],
    })).toMatchObject({ state: "approved", canUseTooling: true });
  });

  it("keeps a participant out entirely", () => {
    const access = resolvePartnerAccess({ role: "participant" });
    expect(access).toMatchObject({ state: "not_partner", canUseTooling: false });
  });

  // An admin has to be able to see what they are being asked to approve.
  it("never closes in front of an admin", () => {
    const access = resolvePartnerAccess({ role: "participant", isAdmin: true });
    expect(access.canUseTooling).toBe(true);
  });
});

describe("shouldAutoApproveCreator — creator approval switched off", () => {
  const completed = { completed: true, approved: false };

  it("approves a creator on the save that first completes their profile", () => {
    expect(shouldAutoApproveCreator({ before: null, after: completed, approvalRequired: false })).toBe(true);
    expect(shouldAutoApproveCreator({
      before: { completed: false }, after: completed, approvalRequired: false,
    })).toBe(true);
  });

  it("leaves everyone waiting while approval is switched on", () => {
    expect(shouldAutoApproveCreator({ before: null, after: completed, approvalRequired: true })).toBe(false);
  });

  // The reason "first" matters: an admin can hold one creator with review
  // off, and their next profile edit must not quietly let them back in.
  it("does not undo a hold when a held creator saves again", () => {
    expect(shouldAutoApproveCreator({
      before: { completed: true }, after: completed, approvalRequired: false,
    })).toBe(false);
  });

  it("does nothing for an incomplete or already-approved profile", () => {
    expect(shouldAutoApproveCreator({
      before: null, after: { completed: false, approved: false }, approvalRequired: false,
    })).toBe(false);
    expect(shouldAutoApproveCreator({
      before: null, after: { completed: true, approved: true }, approvalRequired: false,
    })).toBe(false);
  });
});

// Tim, 2 Dec: a participant can start an idea (free, with "I'm in"), never a paid event.
describe("canHostEvents", () => {
  it("is every account except a participant", () => {
    for (const role of ["creator", "venue_provider", "promoter", "service_provider", "admin"]) {
      expect(canHostEvents({ role })).toBe(true);
    }
    expect(canHostEvents({ role: "participant" })).toBe(false);
    expect(canHostEvents({ role: null })).toBe(false);
    expect(canHostEvents(null)).toBe(false);
  });

  it("lets an admin host whatever role the account carries", () => {
    expect(canHostEvents({ role: "participant", isAdmin: true })).toBe(true);
  });
});

describe("hasPaidTickets", () => {
  it("treats free RSVP tickets as free, even with a stale price on them", () => {
    expect(hasPaidTickets({ ticketSkus: [{ pricingMode: "free_rsvp", pricePerPerson: 25 }] })).toBe(false);
    expect(hasPaidTickets({ ticketSkus: [{ pricingMode: "fixed", pricePerPerson: 0 }] })).toBe(false);
  });

  it("treats a priced ticket, a deposit, pay-what-you-want or an add-on as paid", () => {
    expect(hasPaidTickets({ ticketSkus: [{ pricingMode: "free_rsvp" }, { pricingMode: "fixed", pricePerPerson: 10 }] })).toBe(true);
    expect(hasPaidTickets({ ticketSkus: [{ pricePerPerson: 0, depositPerPerson: 5 }] })).toBe(true);
    expect(hasPaidTickets({ ticketSkus: [{ pricingMode: "pwyw", pricePerPerson: 0 }] })).toBe(true);
    expect(hasPaidTickets({ ticketSkus: [{ pricePerPerson: 0, addonEnabled: true }] })).toBe(true);
  });

  it("falls back to the event price when there are no ticket types", () => {
    expect(hasPaidTickets({ price: "0.00" })).toBe(false);
    expect(hasPaidTickets({ pricePerPerson: "12.50" })).toBe(true);
    expect(hasPaidTickets({})).toBe(false);
    expect(hasPaidTickets(null)).toBe(false);
  });
});

describe("partnerAccessRole — brands and promoters on Match", () => {
  it("lets a brand through: a sponsor profile never changes the role column", () => {
    const role = partnerAccessRole("participant", ["participant", "sponsor"]);
    expect(role).toBe("sponsor");
    expect(resolvePartnerAccess({ role }).canUseTooling).toBe(true);
  });

  it("lets a promoter profile through on a participant account", () => {
    const role = partnerAccessRole("participant", ["participant", "promoter"]);
    expect(resolvePartnerAccess({ role }).canUseTooling).toBe(true);
  });

  it("keeps judging the role column when it is a partner role", () => {
    expect(partnerAccessRole("venue_provider", ["participant", "creator", "venue_provider"])).toBe("venue_provider");
    const role = partnerAccessRole("creator", ["participant", "creator", "sponsor"]);
    expect(resolvePartnerAccess({ role, creatorProfile: { completed: true, approved: false } }).canUseTooling).toBe(false);
  });

  it("still refuses a participant with no business role", () => {
    const role = partnerAccessRole("participant", ["participant"]);
    expect(resolvePartnerAccess({ role }).state).toBe("not_partner");
  });
});
