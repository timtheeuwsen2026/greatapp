/**
 * The codes tried, in order, when an account first gets its referral code
 * (`storage.ensureUserReferralCode`). The short code comes from the start of
 * the user id, so two ids that start the same (demo-koper1 and demo-koper2,
 * or two uuids sharing 8 characters) ask for the same code, and
 * `promoter_code` is unique. Get my link on Promote then failed for the second
 * account every time. A longer code, then one with a random tail, are tried
 * next.
 */
export function referralCodeCandidates(userId: string, randomTail: () => string): string[] {
  const base = userId.replace(/[^a-zA-Z0-9]/g, "").toUpperCase() || "USER";
  return Array.from(new Set([
    `P${base.slice(0, 8)}`,
    `P${base.slice(0, 12)}`,
    `P${base.slice(0, 8)}${randomTail().toUpperCase()}`,
  ]));
}

/** Postgres unique violation: that code is someone else's. */
export function isUniqueViolation(error: unknown): boolean {
  const failure = error as { code?: string; cause?: { code?: string } } | null;
  return failure?.code === "23505" || failure?.cause?.code === "23505";
}
