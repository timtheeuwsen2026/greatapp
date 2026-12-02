-- A venue's open slots (Tim, 2 Dec, boards PF1, PF4 and PF5): what it opens,
-- on which weekdays, the time, spots, price per person and who it is open to.

CREATE TABLE IF NOT EXISTS venue_open_slots (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id varchar NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
  created_by varchar NOT NULL REFERENCES users(id),
  title varchar(120) NOT NULL,
  weekdays text[] NOT NULL DEFAULT '{}'::text[],
  start_time varchar(5) NOT NULL,
  end_time varchar(5) NOT NULL,
  spots integer NOT NULL,
  price_per_person numeric(10, 2),
  currency varchar(3) NOT NULL DEFAULT 'EUR',
  open_to text[] NOT NULL DEFAULT '{bookings}'::text[],
  starts_on date NOT NULL,
  repeat_weeks integer NOT NULL DEFAULT 1,
  status varchar(20) NOT NULL DEFAULT 'published',
  created_at timestamp DEFAULT now(),
  updated_at timestamp DEFAULT now()
);

CREATE INDEX IF NOT EXISTS venue_open_slots_venue_idx ON venue_open_slots (venue_id);
