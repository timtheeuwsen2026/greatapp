-- Open slots paid online, a minimum group per slot, and saved slots (Tim,
-- 11 Dec; La Huella). Additive and idempotent: runs on every boot.

-- Minimum group: the slot goes ahead once this many people booked. Null: none.
ALTER TABLE venue_open_slots ADD COLUMN IF NOT EXISTS min_people integer;
-- time | day: the minimum counts per time, or across all times of a day.
ALTER TABLE venue_open_slots ADD COLUMN IF NOT EXISTS min_scope varchar(10) NOT NULL DEFAULT 'time';

-- A paid time: the event booking behind the held spot. That booking's status
-- decides whether the spot counts.
ALTER TABLE venue_slot_bookings ADD COLUMN IF NOT EXISTS booking_id varchar;
ALTER TABLE venue_slot_bookings ADD COLUMN IF NOT EXISTS experience_id varchar;
CREATE UNIQUE INDEX IF NOT EXISTS venue_slot_bookings_booking_uq ON venue_slot_bookings (booking_id) WHERE booking_id IS NOT NULL;

-- The hidden event behind one paid time, made when the first person books it.
CREATE TABLE IF NOT EXISTS venue_slot_events (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  slot_id varchar NOT NULL REFERENCES venue_open_slots(id) ON DELETE CASCADE,
  day date NOT NULL,
  start_time varchar(5) NOT NULL,
  experience_id varchar NOT NULL,
  created_at timestamp DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS venue_slot_events_time_uq ON venue_slot_events (slot_id, day, start_time);
CREATE INDEX IF NOT EXISTS venue_slot_events_experience_idx ON venue_slot_events (experience_id);

-- Slot times saved for later. start_time '' is the whole day.
CREATE TABLE IF NOT EXISTS saved_slots (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id varchar NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  slot_id varchar NOT NULL REFERENCES venue_open_slots(id) ON DELETE CASCADE,
  day date NOT NULL,
  start_time varchar(5) NOT NULL DEFAULT '',
  created_at timestamp DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS saved_slots_user_time_uq ON saved_slots (user_id, slot_id, day, start_time);
