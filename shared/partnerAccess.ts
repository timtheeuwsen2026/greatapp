/**
 * Who is allowed to see the partner tooling.
 *
 * Switching an account's role to Creator or Venue used to be the whole check.
 * Anyone with a participant account could flip the switch and land, unverified
 * and un-onboarded, in front of the deal-type builder, the revenue calculator,
 * the Partners tab and the matching feed — which is to say, in front of most of
 * what is commercially distinctive about the platform. That has already been
 * copied off this product once.
 *
 * So access is a *status*, not a role. Selecting the role opens the onboarding
 * that leads to the tooling; an admin approving what was submitted opens the
 * tooling itself. This is deliberately the interim shape — manual approval as
 * the stopgap — until the full onboarding and verification architecture lands.
 * The rules live here so the server enforces and the browser explains the same
 * decision, in the same words.
 */

export type PartnerAccessState =
  /** Not a partner role at all. */
  | "not_partner"
  /** Partner role chosen, nothing submitted yet. Onboarding is the next step. */
  | "onboarding"
  /** Submitted, waiting on an admin. */
  | "pending_review"
  /** Approved — the tooling is open. */
  | "approved";

export type PartnerAccess = {
  state: PartnerAccessState;
  /** The only thing callers should branch on to show or hide tooling. */
  canUseTooling: boolean;
  /** Where to send someone who has not started, or null when there is nowhere to go. */
  onboardingHref: string | null;
  title: string;
  message: string;
};

export type PartnerAccessInput = {
  role?: string | null;
  isAdmin?: boolean;
  /** The creator's own profile, where they have one. */
  creatorProfile?: { completed?: boolean | null; approved?: boolean | null } | null;
  /** Every space this account has listed, in whatever state. */
  venues?: Array<{ status?: string | null }> | null;
};

export const PARTNER_ROLES = ["creator", "venue_provider", "promoter", "service_provider"] as const;

export function isPartnerRole(role: unknown): boolean {
  return (PARTNER_ROLES as readonly string[]).includes(String(role ?? ""));
}

/**
 * The role the gate judges. The role column when it is a partner role; else
 * the first business role the account holds (`roles` from
 * server/accountRoles.ts). A brand is a sponsor profile and never changes the
 * role column, and a promoter profile does not either, so judging the column
 * alone shut brands and those promoters out of Match although the profile
 * menu offers them the role (Tim, 14 Dec).
 */
export function partnerAccessRole(role: string | null | undefined, roles: readonly string[] | null | undefined): string {
  const current = String(role ?? "");
  if (isPartnerRole(current)) return current;
  const held = roles ?? [];
  for (const candidate of [...PARTNER_ROLES, "sponsor"]) {
    if (held.includes(candidate)) return candidate;
  }
  return current || "participant";
}

const OPEN: Omit<PartnerAccess, "state"> = {
  canUseTooling: true,
  onboardingHref: null,
  title: "",
  message: "",
};

export function resolvePartnerAccess(input: PartnerAccessInput): PartnerAccess {
  const role = String(input.role ?? "");

  // An admin reviewing a submission has to be able to see what they are
  // approving, so the gate never closes in front of them.
  if (input.isAdmin) return { ...OPEN, state: "approved" };

  if (!isPartnerRole(role) && role !== "sponsor") {
    return {
      state: "not_partner",
      canUseTooling: false,
      onboardingHref: "/profile-setup",
      title: "This is for creators, venues and promoters",
      message:
        "Choose a partner role from your account first. You can switch back at any time.",
    };
  }

  if (role === "creator") {
    const profile = input.creatorProfile;
    if (!profile || !profile.completed) {
      return {
        state: "onboarding",
        canUseTooling: false,
        onboardingHref: "/creator/profile-setup",
        title: "Finish your creator profile first",
        message:
          "The builder, the revenue calculator and Deals open once your profile "
          + "is complete and approved. It takes a couple of minutes.",
      };
    }
    if (!profile.approved) {
      return {
        state: "pending_review",
        canUseTooling: false,
        onboardingHref: null,
        title: "Your profile is with our team",
        message:
          "We review every new creator before opening the deal tooling. You'll be emailed "
          + "the moment it's approved — usually within a working day.",
      };
    }
    return { ...OPEN, state: "approved" };
  }

  if (role === "venue_provider") {
    const venues = Array.isArray(input.venues) ? input.venues : [];
    const statuses = venues.map((venue) => String(venue?.status ?? "").toLowerCase());
    if (statuses.includes("approved")) return { ...OPEN, state: "approved" };
    // A draft is not a submission: the listing form is still open to them, but
    // the tooling is not.
    if (statuses.some((status) => status === "pending")) {
      return {
        state: "pending_review",
        canUseTooling: false,
        onboardingHref: null,
        title: "Your space is with our team",
        message:
          "We review every new space before opening the deal tooling. You'll be emailed "
          + "the moment it's approved — usually within a working day.",
      };
    }
    return {
      state: "onboarding",
      canUseTooling: false,
      onboardingHref: "/venues/new",
      title: "List your space first",
      message:
        "Deal types, Deals and matching open once your space is listed and "
        + "approved. Start with what kind of space you're listing.",
    };
  }

  // Promoters, service providers and brands have no admin review of their own
  // yet, so the role is the check. Named explicitly rather than falling through, so
  // adding a review step for them is a change in one place.
  return { ...OPEN, state: "approved" };
}

/**
 * Should saving this creator profile approve it on the spot?
 *
 * Only while creator approval is switched off, and only on the save that
 * first completes the profile. That second condition is what lets an admin
 * hold one creator even with review off: a held creator already has a
 * completed profile, so their later saves are never a *first* completion and
 * cannot quietly undo the hold.
 *
 * Nothing here reads the request. Approval is decided from the platform
 * setting and the stored profile, so a creator still cannot approve
 * themselves by posting `approved: true`.
 */
export function shouldAutoApproveCreator(input: {
  before?: { completed?: boolean | null } | null;
  after?: { completed?: boolean | null; approved?: boolean | null } | null;
  approvalRequired: boolean;
}): boolean {
  if (input.approvalRequired) return false;
  if (!input.after?.completed || input.after.approved) return false;
  return input.before?.completed !== true;
}

/**
 * Who may host an event: build it in the event builder, sell tickets, run it
 * from the organiser dashboard and use the Collab board (Tim, 2 Dec).
 *
 * Every account except a participant. A participant can still start an idea
 * (free, with "I'm in") — any signed-in account can — but cannot turn it into
 * a paid event. This is the role check only; the deal tooling behind it is
 * still gated by resolvePartnerAccess (onboarding and approval).
 *
 * Used by the server (refusing a participant's paid publish) and the browser
 * (hiding "Make it an event", the builder door and the Collab board), so both
 * make the same decision.
 */
export function canHostEvents(
  user: { role?: string | null; isAdmin?: boolean | null } | null | undefined,
): boolean {
  if (!user) return false;
  if (user.isAdmin) return true;
  const role = String(user.role ?? "");
  return role === "admin" || isPartnerRole(role);
}

/** Said to a participant who tries to publish a paid event. */
export const PAID_EVENT_HOSTS_ONLY_MESSAGE =
  "Participants can post free ideas that people join with \"I'm in\". To sell tickets, "
  + "switch your account to organiser, venue or promoter first.";

type PricedTicket = {
  pricingMode?: string | null;
  pricePerPerson?: number | string | null;
  minPrice?: number | string | null;
  suggestedPrice?: number | string | null;
  depositPerPerson?: number | string | null;
  addonEnabled?: boolean | null;
};

const positive = (value: unknown) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0;
};

/**
 * Does this event (a draft or a create/edit payload) charge anyone?
 *
 * With ticket types, any ticket that is not a free RSVP and asks for money
 * (a price, a minimum, a deposit, pay-what-you-want or an add-on) makes it
 * paid. Without ticket types, the event-level price decides.
 */
export function hasPaidTickets(event: {
  ticketSkus?: unknown;
  pricePerPerson?: number | string | null;
  price?: number | string | null;
} | null | undefined): boolean {
  if (!event) return false;
  const skus = Array.isArray(event.ticketSkus) ? (event.ticketSkus as PricedTicket[]) : [];
  if (skus.length > 0) {
    return skus.some((sku) => {
      if (!sku || sku.pricingMode === "free_rsvp") return false;
      return sku.pricingMode === "pwyw"
        || sku.pricingMode === "combi"
        || sku.addonEnabled === true
        || positive(sku.pricePerPerson)
        || positive(sku.minPrice)
        || positive(sku.depositPerPerson);
    });
  }
  return positive(event.pricePerPerson) || positive(event.price);
}
