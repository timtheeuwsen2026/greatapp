-- Delete means delete (Tim, 10 Dec). A venue that nothing points at is removed
-- for real. One that events, offers, deal rooms, slots or availability still
-- point at is archived instead: kept for those records, hidden from every
-- public, owner and admin list, and never counted as a rejection.
-- Additive and idempotent: runs on every boot.
ALTER TABLE venues ADD COLUMN IF NOT EXISTS archived_at timestamp;
