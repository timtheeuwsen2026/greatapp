-- Open slots: bookable times, the card's line and photo, ticket types,
-- add-ons, a booking-system sync, and real spots on free times (Tim, 9 Dec;
-- La Huella, 10 Dec). Additive and idempotent: runs on every boot.

-- Minutes per bookable time. Null keeps the whole block as one booking.
ALTER TABLE venue_open_slots ADD COLUMN IF NOT EXISTS slot_minutes integer;
-- One line on what people do, and the card photo (falls back to the venue photo).
ALTER TABLE venue_open_slots ADD COLUMN IF NOT EXISTS description text;
ALTER TABLE venue_open_slots ADD COLUMN IF NOT EXISTS photo_url text;
-- paid | free | pwyw. Existing slots stay paid; a paid slot with no price reads as free.
ALTER TABLE venue_open_slots ADD COLUMN IF NOT EXISTS ticket_type varchar(20) NOT NULL DEFAULT 'paid';
-- Optional extras from the venue's add-on catalog.
ALTER TABLE venue_open_slots ADD COLUMN IF NOT EXISTS addons jsonb NOT NULL DEFAULT '[]'::jsonb;
-- For a future sync with a booking system (Aimharder, Momence, Mindbody).
ALTER TABLE venue_open_slots ADD COLUMN IF NOT EXISTS external_id varchar(255);
ALTER TABLE venue_open_slots ADD COLUMN IF NOT EXISTS last_synced_at timestamp;

-- A spot held on one time of a slot. Spots left = the slot's spots less the
-- people of confirmed bookings with the same slot, day and start time.
CREATE TABLE IF NOT EXISTS venue_slot_bookings (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  slot_id varchar NOT NULL REFERENCES venue_open_slots(id) ON DELETE CASCADE,
  venue_id varchar NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
  user_id varchar NOT NULL REFERENCES users(id),
  day date NOT NULL,
  start_time varchar(5) NOT NULL,
  end_time varchar(5) NOT NULL,
  people integer NOT NULL DEFAULT 1,
  status varchar(20) NOT NULL DEFAULT 'confirmed',
  note text,
  addons jsonb NOT NULL DEFAULT '[]'::jsonb,
  cancelled_at timestamp,
  created_at timestamp DEFAULT now(),
  updated_at timestamp DEFAULT now()
);
CREATE INDEX IF NOT EXISTS venue_slot_bookings_time_idx ON venue_slot_bookings (slot_id, day, start_time);
CREATE INDEX IF NOT EXISTS venue_slot_bookings_user_idx ON venue_slot_bookings (user_id);
