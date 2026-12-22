import { and, eq, isNull, sql, type SQL } from "drizzle-orm";
import { creatorProfiles, managedListings, promoterProfiles, users, venues, type ManagedListing } from "@shared/schema";
import { LISTING_ROLE, type ListingKind } from "@shared/growth";
import { db } from "./db";

/**
 * Handing a page over to its owner (Tim, 21 Dec, point 123).
 *
 * A page a growth manager makes sits on a holding account of its own. Taking
 * it over moves everything that account has (the venue or profile, deal rooms,
 * offers, slots, bookings) to the owner's account, in one transaction, and
 * deletes the empty holding account. It works once.
 */

export class GrowthError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Column = { table: string; column: string };

const codeOf = (error: any): string | undefined => error?.code ?? error?.cause?.code;
const UNIQUE_VIOLATION = "23505";
const FOREIGN_KEY_VIOLATION = "23503";

/** Who set pages up and who took them over is history, not something to move. */
const NOT_MOVED = new Set(["managed_listings", "growth_managers"]);
/** Columns that hold an account id without a foreign key. */
const UNLINKED: Column[] = [
  { table: "user_notices", column: "user_id" },
  { table: "discount_links", column: "created_by" },
];

/** Every column that holds an account id, read from the database so a new table is never forgotten. */
async function accountColumns(tx: Tx): Promise<Column[]> {
  const result: any = await tx.execute(sql`
    select c.relname as "table", a.attname as "column"
    from pg_constraint k
    join pg_class c on c.oid = k.conrelid
    join pg_attribute a on a.attrelid = k.conrelid and a.attnum = k.conkey[1]
    where k.contype = 'f' and k.confrelid = 'users'::regclass and array_length(k.conkey, 1) = 1
      and pg_table_is_visible(c.oid)
    order by 1, 2`);
  const linked = (result.rows as Column[]).filter((row) => !NOT_MOVED.has(row.table));
  return [...linked, ...UNLINKED];
}

/** The other side of a deal room, so nobody ends up in a room with themselves. */
function notWithThemselves({ table, column }: Column, to: string): SQL {
  if (table !== "deal_rooms") return sql``;
  const other = column === "initiator_id" ? "counterpart_id" : "initiator_id";
  return sql` and ${sql.identifier(other)} <> ${to}`;
}

/** Move every record of one account to another. What the new account already has stays as it is. */
export async function moveAccountRecords(tx: Tx, from: string, to: string): Promise<void> {
  const columns = await accountColumns(tx);
  // One question first, instead of an update for every table of the site.
  const found: any = await tx.execute(sql.join(
    columns.map(({ table, column }, index) =>
      sql`select ${sql.raw(String(index))} as i where exists (select 1 from ${sql.identifier(table)} where ${sql.identifier(column)} = ${from})`),
    sql` union all `,
  ));
  for (const { i } of found.rows as Array<{ i: number }>) {
    const at = columns[Number(i)];
    const table = sql.identifier(at.table);
    const column = sql.identifier(at.column);
    const extra = notWithThemselves(at, to);
    try {
      await tx.transaction(async (step) => {
        await step.execute(sql`update ${table} set ${column} = ${to} where ${column} = ${from}${extra}`);
      });
    } catch (error) {
      if (codeOf(error) !== UNIQUE_VIOLATION) throw error;
      // The new owner already has one of these (a saved event, a read mark):
      // move the others one by one and leave the double.
      const rows: any = await tx.execute(sql`select ctid::text as id from ${table} where ${column} = ${from}${extra}`);
      for (const row of rows.rows as Array<{ id: string }>) {
        try {
          await tx.transaction(async (step) => {
            await step.execute(sql`update ${table} set ${column} = ${to} where ctid = ${row.id}::tid`);
          });
        } catch (rowError) {
          if (codeOf(rowError) !== UNIQUE_VIOLATION) throw rowError;
        }
      }
    }
  }
}

/** Delete a holding account nothing points at any more. True when it is gone. */
export async function deleteIfEmpty(tx: Tx | typeof db, accountId: string): Promise<boolean> {
  try {
    await tx.transaction(async (step) => {
      await step.delete(users).where(and(eq(users.id, accountId), isNull(users.email)));
    });
    return true;
  } catch (error) {
    if (codeOf(error) !== FOREIGN_KEY_VIOLATION) throw error;
    return false;
  }
}

const GONE = "This page is no longer there. Ask the person who sent you the link.";

/** Give a page to an account. `accepted` is true when the owner took it over themselves and agreed to the terms. */
export async function handOverListing(
  listingId: string,
  owner: { id: string; email: string | null },
  opts: { accepted: boolean; claimToken?: string },
): Promise<ManagedListing> {
  return db.transaction(async (tx) => {
    const [listing] = await tx.select().from(managedListings).where(eq(managedListings.id, listingId)).for("update").limit(1);
    if (!listing || listing.removedAt || !listing.accountId) throw new GrowthError(404, GONE);
    if (listing.claimedAt) throw new GrowthError(409, "This page has already been taken over");
    // The link was replaced while this page was open.
    if (opts.claimToken && listing.claimToken !== opts.claimToken) throw new GrowthError(404, GONE);
    const kind = listing.kind as ListingKind;
    const from = listing.accountId;

    const [account] = await tx.select({ id: users.id, role: users.role }).from(users).where(eq(users.id, owner.id)).for("update").limit(1);
    if (!account) throw new GrowthError(404, "That account was not found");
    if (account.id === from) throw new GrowthError(409, "This page has already been taken over");

    if (kind === "venue") {
      const [venue] = listing.venueId
        ? await tx.select({ id: venues.id, status: venues.status, createdBy: venues.createdBy }).from(venues).where(eq(venues.id, listing.venueId)).limit(1)
        : [];
      if (!venue || venue.status === "archived" || venue.createdBy !== from) throw new GrowthError(404, GONE);
    } else {
      // An account has one community page and one promoter page.
      const profiles = kind === "community" ? creatorProfiles : promoterProfiles;
      const [page] = await tx.select({ id: profiles.id }).from(profiles).where(eq(profiles.userId, from)).limit(1);
      if (!page) throw new GrowthError(404, GONE);
      const [own] = await tx.select({ id: profiles.id }).from(profiles).where(eq(profiles.userId, account.id)).limit(1);
      if (own) throw new GrowthError(409, `This account already has a ${kind} page. Use another account for this one.`);
    }

    await moveAccountRecords(tx, from, account.id);

    if (kind === "community") {
      await tx.update(creatorProfiles).set({
        ...(owner.email ? { payoutEmail: owner.email } : {}),
        ...(opts.accepted ? { termsAccepted: true, termsAcceptedAt: new Date() } : {}),
        updatedAt: new Date(),
      }).where(eq(creatorProfiles.userId, account.id));
    }
    if (kind === "venue" && owner.email) {
      await tx.update(venues)
        .set({ contactEmail: sql`coalesce(nullif(${venues.contactEmail}, ''), ${owner.email})` as any, updatedAt: new Date() } as any)
        .where(eq(venues.id, listing.venueId!));
    }
    // A participant becomes a partner. Any other role, admin included, stays.
    if (!account.role || account.role === "participant") {
      await tx.update(users).set({ role: LISTING_ROLE[kind], updatedAt: new Date() }).where(eq(users.id, account.id));
    }
    const [done] = await tx.update(managedListings)
      .set({ claimedBy: account.id, claimedAt: new Date(), updatedAt: new Date() })
      .where(eq(managedListings.id, listing.id))
      .returning();
    await deleteIfEmpty(tx, from);
    return done;
  });
}
