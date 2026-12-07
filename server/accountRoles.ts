import { eq, sql } from "drizzle-orm";
import { db } from "./db";
import { creatorProfiles, promoterProfiles, serviceProviders, sponsorProfiles, venues } from "@shared/schema";
import { accountRoles, type AccountRole } from "@shared/accountRoles";

async function exists(query: Promise<Array<unknown>>): Promise<boolean> {
  try {
    return (await query).length > 0;
  } catch {
    // One missing table or failed lookup must not take the account away.
    return false;
  }
}

/** Every role the account holds, read from the profiles it actually has. */
export async function rolesForUser(user: { id: string; role?: string | null }, isAdmin: boolean): Promise<AccountRole[]> {
  const [hasCreatorProfile, ownsVenue, hasPromoterProfile, ownsServiceProvider, hasSponsorProfile] = await Promise.all([
    exists(db.select({ one: sql`1` }).from(creatorProfiles).where(eq(creatorProfiles.userId, user.id)).limit(1)),
    exists(db.select({ one: sql`1` }).from(venues).where(eq(venues.createdBy, user.id)).limit(1)),
    exists(db.select({ one: sql`1` }).from(promoterProfiles).where(eq(promoterProfiles.userId, user.id)).limit(1)),
    exists(db.select({ one: sql`1` }).from(serviceProviders).where(eq(serviceProviders.createdBy, user.id)).limit(1)),
    exists(db.select({ one: sql`1` }).from(sponsorProfiles).where(eq(sponsorProfiles.userId, user.id)).limit(1)),
  ]);
  return accountRoles({ role: user.role, isAdmin, hasCreatorProfile, ownsVenue, hasPromoterProfile, ownsServiceProvider, hasSponsorProfile });
}
