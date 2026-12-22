-- Growth managers and cities (Tim, 21 Dec; points 123 and 124).
-- Idempotent: runs on every boot.

-- A community shows in its home city, and in the extra cities it adds.
ALTER TABLE creator_profiles ADD COLUMN IF NOT EXISTS extra_cities text[] NOT NULL DEFAULT '{}'::text[];

-- Who may set up partners, and in which cities. Not the admin role: an admin
-- check never passes for a growth manager, so payouts stay closed. Kept by
-- email, so someone can be added before they have an account.
CREATE TABLE IF NOT EXISTS growth_managers (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  email varchar NOT NULL,
  name varchar(120),
  cities text[] NOT NULL DEFAULT '{}'::text[],
  added_by varchar REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS growth_managers_email_unique ON growth_managers (lower(email));

-- A listing set up for a partner. It sits on a holding account of its own
-- (account_id) until the partner takes it over; then claimed_by is set and
-- everything the holding account had has moved to the partner's account. The
-- empty holding account is deleted, so account_id is no foreign key: a link to
-- a community's old address still finds who has it now.
CREATE TABLE IF NOT EXISTS managed_listings (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  kind varchar(20) NOT NULL,
  account_id varchar,
  venue_id varchar REFERENCES venues(id) ON DELETE SET NULL,
  name varchar(200) NOT NULL,
  city varchar NOT NULL,
  contact_email varchar,
  claim_token varchar NOT NULL,
  created_by varchar REFERENCES users(id) ON DELETE SET NULL,
  invited_at timestamp,
  claimed_by varchar REFERENCES users(id) ON DELETE SET NULL,
  claimed_at timestamp,
  removed_at timestamp,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS managed_listings_claim_token_unique ON managed_listings (claim_token);
CREATE INDEX IF NOT EXISTS managed_listings_account_idx ON managed_listings (account_id);
CREATE INDEX IF NOT EXISTS managed_listings_venue_idx ON managed_listings (venue_id);
