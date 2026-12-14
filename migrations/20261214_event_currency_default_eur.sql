-- New events and ideas are in euros (Tim, 14 Dec: "Currency defaults to USD").
-- Only the column default changes: rows that already exist keep their currency.
-- The server also sets "eur" on a new draft that names none, so this is the
-- database's own default catching up. Idempotent: safe to run on every boot.
ALTER TABLE experience_drafts ALTER COLUMN currency SET DEFAULT 'eur';
ALTER TABLE experiences ALTER COLUMN currency SET DEFAULT 'eur';
