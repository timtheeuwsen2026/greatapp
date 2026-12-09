-- Venue Schedule (point 78, board D7), usual terms (Slot 6) and the generic
-- availability model (point 79a(13)). Idempotent: runs on every boot.

-- An open slot is one slot (a single session) or several hours (one opening,
-- people book a spot within it). Its price is per person, per hour, per slot,
-- or "different" in words. A slot the venue has not confirmed for a while
-- expires: confirmed_at is when it last said the slot is still open.
ALTER TABLE venue_open_slots ADD COLUMN IF NOT EXISTS kind varchar(20) NOT NULL DEFAULT 'slot';
ALTER TABLE venue_open_slots ADD COLUMN IF NOT EXISTS price_unit varchar(20) NOT NULL DEFAULT 'person';
ALTER TABLE venue_open_slots ADD COLUMN IF NOT EXISTS price_note text;
ALTER TABLE venue_open_slots ADD COLUMN IF NOT EXISTS source varchar(30) NOT NULL DEFAULT 'manual';
ALTER TABLE venue_open_slots ADD COLUMN IF NOT EXISTS confirmed_at timestamp;
UPDATE venue_open_slots SET confirmed_at = COALESCE(updated_at, created_at, now()) WHERE confirmed_at IS NULL;

-- Availability is stored as periods with a status and a source. Imported rows
-- carry when they were last read from their source.
ALTER TABLE venue_availability ADD COLUMN IF NOT EXISTS last_synced_at timestamp;
ALTER TABLE venue_availability ADD COLUMN IF NOT EXISTS inventory_id varchar;

-- One inventory concept for rooms, beds, spaces and spots: a type, a
-- quantity, a capacity per unit and a price rule. No room records or names.
CREATE TABLE IF NOT EXISTS venue_inventory (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id varchar NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
  type varchar(20) NOT NULL,
  label varchar(120),
  quantity integer NOT NULL DEFAULT 1,
  capacity_per_unit integer NOT NULL DEFAULT 1,
  price_rule jsonb,
  source varchar(30) NOT NULL DEFAULT 'manual',
  external_id varchar(255),
  last_synced_at timestamp,
  created_at timestamp DEFAULT now(),
  updated_at timestamp DEFAULT now()
);
CREATE INDEX IF NOT EXISTS venue_inventory_venue_idx ON venue_inventory (venue_id);

-- Slot 6: the venue's usual terms, the start of every collab, and whether it
-- approves every collab request first.
ALTER TABLE venues ADD COLUMN IF NOT EXISTS usual_terms jsonb;
ALTER TABLE venues ADD COLUMN IF NOT EXISTS ask_me_first boolean NOT NULL DEFAULT false;
