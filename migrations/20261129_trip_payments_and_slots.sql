-- Deposit trips (Tim, 29 Nov): the balance is charged to the card saved at the
-- deposit. When that charge fails, the participant gets a payment link that
-- never expires (it opens a fresh Stripe Checkout when clicked).
--   balance_charge_status: null (not tried) | processing | succeeded | failed
--   balance_link_token: the credential behind /api/trip-balance/pay/:token
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS balance_charge_status varchar(20);
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS balance_charge_attempted_at timestamp;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS balance_charge_error text;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS balance_link_token varchar(64);
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS balance_checkout_session_id varchar;
CREATE UNIQUE INDEX IF NOT EXISTS bookings_balance_link_token_key ON bookings (balance_link_token);
