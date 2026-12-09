/**
 * Where the B2B Plan tab goes (point 79(3)) until the one B2B Plan page with
 * the six steps (board B2B2) is built: the organiser's events, a venue's
 * Schedule, or a promoter's promoted events. The tab's route, /business/plan,
 * stays the same, so the app config does not change when B2B2 lands.
 */
export function venueScheduleHref(): string {
  return "/venue-dashboard?tab=schedule";
}

export function b2bPlanHref(roles: readonly string[] | null | undefined): string {
  const list = roles ?? [];
  if (list.includes("creator") || list.includes("admin")) return "/creator-dashboard?tab=experiences";
  if (list.includes("venue_provider")) return venueScheduleHref();
  if (list.includes("promoter")) return "/promoter";
  return "/creator-dashboard?tab=experiences";
}
