/**
 * Every role an account has (Tim and Muhammad, 5 Dec; B2B mode, point 79).
 * The app reads `roles` from /api/auth/user to show the B2B tab bar and the
 * switch in the profile. `role` stays the one the account is using now.
 *
 *   participant       everyone
 *   creator           organiser / community
 *   venue_provider    venue
 *   promoter          promoter / affiliate
 *   service_provider  photographer, DJ, coach
 *   sponsor           brand
 *   admin             admin
 */
export const ACCOUNT_ROLES = ["participant", "creator", "venue_provider", "promoter", "service_provider", "sponsor", "admin"] as const;
export type AccountRole = (typeof ACCOUNT_ROLES)[number];

export type AccountRoleFacts = {
  /** The role field on the account: the one in use now. */
  role?: string | null;
  isAdmin?: boolean;
  hasCreatorProfile?: boolean;
  ownsVenue?: boolean;
  hasPromoterProfile?: boolean;
  ownsServiceProvider?: boolean;
  hasSponsorProfile?: boolean;
};

/** The roles in a fixed order, participant first, each once. */
export function accountRoles(facts: AccountRoleFacts): AccountRole[] {
  const has = new Set<AccountRole>(["participant"]);
  const current = String(facts.role ?? "");
  if ((ACCOUNT_ROLES as readonly string[]).includes(current)) has.add(current as AccountRole);
  if (facts.hasCreatorProfile) has.add("creator");
  if (facts.ownsVenue) has.add("venue_provider");
  if (facts.hasPromoterProfile) has.add("promoter");
  if (facts.ownsServiceProvider) has.add("service_provider");
  if (facts.hasSponsorProfile) has.add("sponsor");
  if (facts.isAdmin) has.add("admin");
  return ACCOUNT_ROLES.filter((role) => has.has(role));
}

/** True when the account has any business role, so the app can offer the B2B mode. */
export function hasBusinessRole(roles: readonly string[]): boolean {
  return roles.some((role) => role !== "participant");
}
