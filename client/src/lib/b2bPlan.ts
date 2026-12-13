/**
 * Where the B2B Plan tab goes (point 79(3)) until the one B2B Plan page with
 * the six steps (board B2B2) is built: the organiser's events, a venue's
 * Schedule, or a promoter's promoted events. The tab's route, /business/plan,
 * stays the same, so the app config does not change when B2B2 lands.
 */
export function venueScheduleHref(): string {
  return "/venue-dashboard?tab=schedule";
}

export function b2bPlanHref(roles: readonly string[] | null | undefined, mode?: string | null): string {
  const list = roles ?? [];
  // The role in use first (point 91): a venue that is also an organiser
  // sees its Schedule when it uses the app "As venue".
  if (mode === "venue_provider" && list.includes("venue_provider")) return venueScheduleHref();
  if (mode === "promoter" && list.includes("promoter")) return "/promoter";
  if (mode === "creator" && list.includes("creator")) return "/creator-dashboard?tab=experiences";
  if (list.includes("creator") || list.includes("admin")) return "/creator-dashboard?tab=experiences";
  if (list.includes("venue_provider")) return venueScheduleHref();
  if (list.includes("promoter")) return "/promoter";
  return "/creator-dashboard?tab=experiences";
}
