import { categoryLabel } from "./eventCategories";
import { OTHER_ID, PARTNER_NEEDS, PROMOTER_TYPES } from "./partnerTaxonomy";

/**
 * The words on the profile pages of a community and a brand (Tim, 2 Dec,
 * boards PF2, PF3 and PF5), made from what they filled in when they joined so
 * nobody types it twice. Every section is built from a real field: a field
 * that is empty gives an empty list, and the page leaves the section out.
 */

/** Unique, non-empty, in order. */
function unique(list: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of list) {
    const value = String(entry ?? "").trim();
    const key = value.toLowerCase();
    if (!value || seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out;
}

/** The field labels for stored category ids ("move" → "Move"), old values included. */
export function categoryLabels(ids: unknown, other?: string | null): string[] {
  const list = Array.isArray(ids) ? ids : ids ? [ids] : [];
  return unique(list.map((id) => (id === OTHER_ID ? other || "" : categoryLabel(id))));
}

/** "Venue", "Sponsor" … for a creator's standing "looking for". */
export function needLabels(ids: unknown, other?: string | null): string[] {
  const list = Array.isArray(ids) ? ids : [];
  return unique(list.map((id) => (id === OTHER_ID ? other || "" : PARTNER_NEEDS.find((need) => need.id === id)?.label ?? "")));
}

export type ProfileRow = { label: string; value: string };

// ── Community (a creator account acting as a community) ─────────────────────

export type CommunityProfileInput = {
  displayName: string;
  city?: string | null;
  location?: string | null;
  category?: string | null;
  categoryOther?: string | null;
  lookingFor?: string[] | null;
  lookingForOther?: string | null;
  expertiseTags?: string[] | null;
  openToPerks?: boolean | null;
  openToPromoters?: boolean | null;
};

export type CommunityProfileWords = {
  kicker: string;
  subline: string;
  chips: Array<{ label: string; tone: "amber" | "green" | "brand" }>;
  lookingFor: string[];
  openTo: string[];
  interests: string[];
};

export function communityProfileWords(profile: CommunityProfileInput, upcomingEvents: number): CommunityProfileWords {
  const field = categoryLabels(profile.category ? [profile.category] : [], profile.categoryOther)[0] ?? "";
  const looking = needLabels(profile.lookingFor, profile.lookingForOther);
  const city = profile.city || profile.location || "";
  const chips: CommunityProfileWords["chips"] = [];
  if ((profile.lookingFor || []).includes("venue")) chips.push({ label: "Looking for a venue", tone: "amber" });
  else if ((profile.lookingFor || []).includes("sponsor")) chips.push({ label: "Looking for a sponsor", tone: "amber" });
  if (field) chips.push({ label: field, tone: "brand" });

  const openTo: string[] = [];
  if (profile.openToPerks) openTo.push("Perks or credits as part of a deal");
  if (profile.openToPromoters) openTo.push("Promoters");

  return {
    kicker: ["COMMUNITY", field.toUpperCase()].filter(Boolean).join(" · "),
    subline: [
      city,
      upcomingEvents > 0 ? `${upcomingEvents} upcoming ${upcomingEvents === 1 ? "event" : "events"}` : "",
    ].filter(Boolean).join(" · "),
    chips,
    lookingFor: looking,
    openTo,
    interests: unique([field, ...(profile.expertiseTags || [])]),
  };
}

// ── Brand (a sponsor profile, a brand promoter, or both) ────────────────────

export type BrandSponsorInput = {
  displayName?: string | null;
  sponsorCategories?: string[] | null;
  targetAudience?: string | null;
  offering?: string | null;
  offerDescription?: string | null;
  openToContact?: boolean | null;
} | null;

export type BrandPromoterInput = {
  displayName?: string | null;
  bio?: string | null;
  promoterType?: string | null;
  promoterTypeOther?: string | null;
  city?: string | null;
  category?: string | null;
  categoryOther?: string | null;
  promotesCategories?: string[] | null;
  typicalReach?: string | null;
  openToCommissionDeals?: boolean | null;
} | null;

export type BrandProfileWords = {
  kicker: string;
  subline: string;
  chips: Array<{ label: string; tone: "green" | "brand" }>;
  offers: ProfileRow[];
  lookingFor: string[];
  lookingForRows: ProfileRow[];
  interests: string[];
  openToCollab: boolean;
};

export function offeringLabel(offering: string | null | undefined): string {
  if (offering === "budget") return "Sponsorship";
  if (offering === "both") return "Goods and sponsorship";
  if (offering === "product") return "Goods";
  return "";
}

export function brandProfileWords(sponsor: BrandSponsorInput, promoter: BrandPromoterInput): BrandProfileWords {
  const roles = unique([
    sponsor ? "Sponsor" : "",
    promoter ? "Promoter" : "",
  ]);
  const field = promoter ? categoryLabels(promoter.category ? [promoter.category] : [], promoter.categoryOther)[0] ?? "" : "";
  const promoterType = promoter?.promoterType === OTHER_ID
    ? promoter?.promoterTypeOther || ""
    : PROMOTER_TYPES.find((type) => type.id === promoter?.promoterType)?.label ?? "";
  const openToCollab = sponsor ? sponsor.openToContact !== false : !!promoter;

  const chips: BrandProfileWords["chips"] = [];
  if (openToCollab) chips.push({ label: "Open to collab", tone: "green" });
  const offering = sponsor?.offering;
  if (offering === "product" || offering === "both") chips.push({ label: "Goods", tone: "brand" });
  if (offering === "budget" || offering === "both") chips.push({ label: "Sponsorship", tone: "brand" });
  if (promoter && promoter.openToCommissionDeals !== false) chips.push({ label: "Commission deals", tone: "brand" });

  const offers: ProfileRow[] = [];
  if (sponsor && offeringLabel(offering)) {
    offers.push({ label: offeringLabel(offering), value: (sponsor.offerDescription || "").trim() });
  }
  if (promoter?.typicalReach) offers.push({ label: "Reach", value: promoter.typicalReach.trim() });

  const lookingForRows: ProfileRow[] = [];
  if (sponsor?.targetAudience) lookingForRows.push({ label: "Audience", value: sponsor.targetAudience.trim() });
  if (promoter?.city) lookingForRows.push({ label: "City", value: promoter.city.trim() });

  return {
    kicker: ["BRAND", ...roles.map((role) => role.toUpperCase())].join(" · "),
    subline: unique([field, promoterType && promoterType !== "Brand" ? promoterType : "", promoter?.city]).join(" · "),
    chips,
    offers,
    lookingFor: unique([
      ...categoryLabels(sponsor?.sponsorCategories),
      ...categoryLabels(promoter?.promotesCategories),
    ]),
    lookingForRows,
    interests: field ? [field] : [],
    openToCollab,
  };
}

/** A brand promoter is a promoter who said they are a brand. Influencers are people, not brands. */
export function isBrandPromoter(promoter: { promoterType?: string | null } | null | undefined): boolean {
  return promoter?.promoterType === "brand";
}

// ── Venue ────────────────────────────────────────────────────────────────────

/** "Groups of 10 to 30", "Groups from 10", "Groups up to 30"; empty when unset. */
export function groupSizeLabel(min: unknown, max: unknown): string {
  const low = Number(min) > 0 ? Math.floor(Number(min)) : 0;
  const high = Number(max) > 0 ? Math.floor(Number(max)) : 0;
  if (low && high) return low === high ? `Groups of ${low}` : `Groups of ${Math.min(low, high)} to ${Math.max(low, high)}`;
  if (low) return `Groups from ${low}`;
  if (high) return `Groups up to ${high}`;
  return "";
}

/** The type in the header: the first category the venue picked ("Co-working Space"). */
export function venueTypeLabel(venue: { categories?: string[] | null; venueType?: string | null }): string {
  const first = (venue.categories || []).map((entry) => String(entry || "").replace(/_/g, " ").trim()).find(Boolean);
  if (first) return first;
  return venue.venueType === "daytime" ? "Daytime space" : "";
}
