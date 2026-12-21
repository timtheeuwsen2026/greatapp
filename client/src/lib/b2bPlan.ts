/**
 * Where the B2B Plan tab goes (point 79(3)) until the one B2B Plan page with
 * the six steps (board B2B2) is built: the organiser's events, a venue's
 * Schedule, a promoter's promoted events, or the events a brand is a partner
 * on. The tab's route, /business/plan, stays the same, so the app config does
 * not change when B2B2 lands.
 */
export function venueScheduleHref(): string {
  return "/venue-dashboard?tab=schedule";
}

/** Partner Home: the events a brand is a partner on. */
export const BRAND_PLAN_HREF = "/partner";

/** A service provider's own dashboard: its services and bookings. */
export const PROVIDER_PLAN_HREF = "/service-provider-dashboard";

export function b2bPlanHref(roles: readonly string[] | null | undefined, mode?: string | null): string {
  const list = roles ?? [];
  // The role in use first (point 91): a venue that is also an organiser
  // sees its Schedule when it uses the app "As venue".
  if (mode === "venue_provider" && list.includes("venue_provider")) return venueScheduleHref();
  if (mode === "promoter" && list.includes("promoter")) return "/promoter";
  if (mode === "creator" && list.includes("creator")) return "/creator-dashboard?tab=experiences";
  // A brand has no events of its own: its plan is the events it is a partner
  // on. The organiser's event list refuses it.
  if (mode === "sponsor" && list.includes("sponsor")) return BRAND_PLAN_HREF;
  if (mode === "service_provider" && list.includes("service_provider")) return PROVIDER_PLAN_HREF;
  if (list.includes("creator") || list.includes("admin")) return "/creator-dashboard?tab=experiences";
  if (list.includes("venue_provider")) return venueScheduleHref();
  if (list.includes("promoter")) return "/promoter";
  if (list.includes("sponsor")) return BRAND_PLAN_HREF;
  if (list.includes("service_provider")) return PROVIDER_PLAN_HREF;
  return "/creator-dashboard?tab=experiences";
}
