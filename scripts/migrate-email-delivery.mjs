import { readFile } from "node:fs/promises";
import pg from "pg";
import { createPostgresConnectionConfig } from "./postgres-connection-config.mjs";

const { Client } = pg;
const migrationUrls = [
  new URL("../migrations/20260717_fulfillment_archive_deal_ledger.sql", import.meta.url),
  new URL("../migrations/20260718_production_email_delivery.sql", import.meta.url),
  new URL("../migrations/20260726_booking_ticket_quantity.sql", import.meta.url),
  new URL("../migrations/20260815_venue_stripe_connect_payouts.sql", import.meta.url),
  new URL("../migrations/20260821_creator_brand_kit.sql", import.meta.url),
  new URL("../migrations/20260823_review_replies.sql", import.meta.url),
  new URL("../migrations/20260827_attendance_milestones.sql", import.meta.url),
  new URL("../migrations/20260828_experience_slugs.sql", import.meta.url),
  new URL("../migrations/20260904_combi_addons_and_manual_deal_lock.sql", import.meta.url),
  new URL("../migrations/20260906_commitment_fee_deal.sql", import.meta.url),
  new URL("../migrations/20260906_perks_attendance_qr_counters.sql", import.meta.url),
  new URL("../migrations/20260908_draft_event_times.sql", import.meta.url),
  new URL("../migrations/20260910_collab_ideas.sql", import.meta.url),
  new URL("../migrations/20260911_backfill_preview_tokens.sql", import.meta.url),
  new URL("../migrations/20260912_retire_access_only_default.sql", import.meta.url),
  new URL("../migrations/20260913_deal_rooms.sql", import.meta.url),
  new URL("../migrations/20260913_grandfather_existing_creators.sql", import.meta.url),
  new URL("../migrations/20260913_partner_onboarding_and_addon_catalog.sql", import.meta.url),
  new URL("../migrations/20260917_partners_model.sql", import.meta.url),
  new URL("../migrations/20260921_venue_barter_deal.sql", import.meta.url),
  new URL("../migrations/20260921_creator_approval_switch.sql", import.meta.url),
  new URL("../migrations/20260922_perk_reward_source_partner.sql", import.meta.url),
  new URL("../migrations/20260924_venue_invite_terms.sql", import.meta.url),
  new URL("../migrations/20260926_event_fees_and_addon_choices.sql", import.meta.url),
  new URL("../migrations/20261014_concept_ideas.sql", import.meta.url),
  new URL("../migrations/20261105_payment_differences.sql", import.meta.url),
  new URL("../migrations/20261106_test_accounts.sql", import.meta.url),
  new URL("../migrations/20261109_payout_disputes.sql", import.meta.url),
  new URL("../migrations/20261111_cities.sql", import.meta.url),
  new URL("../migrations/20261113_event_times.sql", import.meta.url),
  new URL("../migrations/20261116_venue_notices.sql", import.meta.url),
  new URL("../migrations/20261119_hide_from_public.sql", import.meta.url),
  new URL("../migrations/20261120_money_fixes.sql", import.meta.url),
  new URL("../migrations/20261120_idea_needs.sql", import.meta.url),
  new URL("../migrations/20261122_event_categories.sql", import.meta.url),
  new URL("../migrations/20261127_category_groups.sql", import.meta.url),
  new URL("../migrations/20261129_idea_joins.sql", import.meta.url),
  new URL("../migrations/20261129_activity_feed_privacy.sql", import.meta.url),
  new URL("../migrations/20261129_trip_payments_and_slots.sql", import.meta.url),
  new URL("../migrations/20261201_push_tokens.sql", import.meta.url),
  new URL("../migrations/20261201_report_block.sql", import.meta.url),
  new URL("../migrations/20261202_user_suspension.sql", import.meta.url),
  new URL("../migrations/20261202_idea_dates_and_starters.sql", import.meta.url),
  new URL("../migrations/20261202_profiles_and_slots.sql", import.meta.url),
  new URL("../migrations/20261209_schedule_and_terms.sql", import.meta.url),
  new URL("../migrations/20261211_venue_archive.sql", import.meta.url),
  new URL("../migrations/20261211_slot_times_and_bookings.sql", import.meta.url),
  new URL("../migrations/20261213_slot_payment_and_minimum.sql", import.meta.url),
  new URL("../migrations/20261214_match.sql", import.meta.url),
  new URL("../migrations/20261214_event_currency_default_eur.sql", import.meta.url),
  new URL("../migrations/20261221_paid_venue_slots.sql", import.meta.url),
  new URL("../migrations/20261223_growth_managers.sql", import.meta.url),
];

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL must be configured before running production support migrations");
}

const client = new Client(createPostgresConnectionConfig(process.env.DATABASE_URL));

let transactionStarted = false;
let lockAcquired = false;

try {
  await client.connect();
  await client.query("SELECT pg_advisory_lock($1, $2)", [20260718, 1]);
  lockAcquired = true;

  await client.query("BEGIN");
  transactionStarted = true;
  for (const migrationUrl of migrationUrls) {
    const migrationSql = await readFile(migrationUrl, "utf8");
    await client.query(migrationSql);
  }
  await client.query("COMMIT");
  transactionStarted = false;

  console.log(`[Database Migration] ${migrationUrls.length} production support migration(s) applied — schemas are ready`);
} catch (error) {
  if (transactionStarted) {
    await client.query("ROLLBACK").catch(() => undefined);
  }
  console.error("[Database Migration] Production support migrations failed", error);
  process.exitCode = 1;
} finally {
  if (lockAcquired) {
    await client
      .query("SELECT pg_advisory_unlock($1, $2)", [20260718, 1])
      .catch(() => undefined);
  }
  await client.end().catch(() => undefined);
}
