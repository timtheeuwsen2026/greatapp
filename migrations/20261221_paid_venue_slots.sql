-- Paid venue slots (Tim, point 122; Reboot Bruc). Additive and idempotent:
-- runs on every boot.

-- 122.1 Walk-in price, shown crossed out next to the great price. Optional.
ALTER TABLE venue_open_slots ADD COLUMN IF NOT EXISTS walk_in_price numeric(10, 2);
-- 122.4 Refund policy per slot: non_refundable | flexible. Flexible refunds a
-- participant who cancels at least refund_hours before the start.
ALTER TABLE venue_open_slots ADD COLUMN IF NOT EXISTS refund_policy varchar(20) NOT NULL DEFAULT 'non_refundable';
ALTER TABLE venue_open_slots ADD COLUMN IF NOT EXISTS refund_hours integer;
-- 122.5 House rules per slot. Empty: the venue's own house rules.
ALTER TABLE venue_open_slots ADD COLUMN IF NOT EXISTS house_rules text;
-- 122.3 No bookings in the last N hours before the start. Null: until the start.
ALTER TABLE venue_open_slots ADD COLUMN IF NOT EXISTS booking_cutoff_hours integer;
-- 122.2 Repeat every week with no end date (repeat_weeks is then ignored).
ALTER TABLE venue_open_slots ADD COLUMN IF NOT EXISTS repeat_forever boolean NOT NULL DEFAULT false;

-- 122.2 One date of a weekly slot that differs from the series: cancelled by
-- the venue, or changed (time, spots or price) for that date only.
CREATE TABLE IF NOT EXISTS venue_open_slot_dates (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  slot_id varchar NOT NULL REFERENCES venue_open_slots(id) ON DELETE CASCADE,
  day date NOT NULL,
  -- cancelled | changed
  status varchar(20) NOT NULL,
  start_time varchar(5),
  end_time varchar(5),
  spots integer,
  price_per_person numeric(10, 2),
  reason text,
  cancelled_at timestamp,
  cancelled_by varchar,
  created_at timestamp DEFAULT now(),
  updated_at timestamp DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS venue_open_slot_dates_day_uq ON venue_open_slot_dates (slot_id, day);

-- 122.1 Great's fee on venue slots, per venue (admin). Null type: the
-- platform default below. percent: slot_fee_percent of the great price.
-- fixed: slot_fee_fixed per spot. bands: slot_fee_bands, or the platform bands.
ALTER TABLE venues ADD COLUMN IF NOT EXISTS slot_fee_type varchar(10);
ALTER TABLE venues ADD COLUMN IF NOT EXISTS slot_fee_percent numeric(5, 2);
ALTER TABLE venues ADD COLUMN IF NOT EXISTS slot_fee_fixed numeric(10, 2);
ALTER TABLE venues ADD COLUMN IF NOT EXISTS slot_fee_bands jsonb;

-- The platform default for venue slots, editable in admin. Starting setup
-- (Tim, 122.1): up to 14.99 pays 2, 15 to 30 pays 4, above 30 pays 6.
ALTER TABLE platform_settings ADD COLUMN IF NOT EXISTS slot_fee_type varchar(10) NOT NULL DEFAULT 'bands';
ALTER TABLE platform_settings ADD COLUMN IF NOT EXISTS slot_fee_percent numeric(5, 2) NOT NULL DEFAULT 20.00;
ALTER TABLE platform_settings ADD COLUMN IF NOT EXISTS slot_fee_fixed numeric(10, 2) NOT NULL DEFAULT 4.00;
ALTER TABLE platform_settings ADD COLUMN IF NOT EXISTS slot_fee_bands jsonb NOT NULL
  DEFAULT '[{"maxPrice":14.99,"fee":2},{"maxPrice":30,"fee":4},{"maxPrice":null,"fee":6}]'::jsonb;
-- spot: a fixed or band fee is charged per person; booking: once per booking.
ALTER TABLE platform_settings ADD COLUMN IF NOT EXISTS slot_fee_unit varchar(10) NOT NULL DEFAULT 'spot';

-- Per booking, written at checkout so a later change of the venue's fee never
-- restates an existing booking. Null on bookings made before this: those keep
-- ticket_platform_fee_pct.
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS platform_fee_amount numeric(10, 2);
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS platform_fee_rule varchar(80);
-- The slot's refund policy as accepted at checkout (122.4), and when.
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS refund_policy varchar(20);
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS refund_hours integer;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS policy_accepted_at timestamp;
-- Cancelled by the participant without a refund: the spot is free again, the
-- money is kept and the venue is still paid for it (122.4, 122.8).
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS keep_payment_on_cancel boolean NOT NULL DEFAULT false;
