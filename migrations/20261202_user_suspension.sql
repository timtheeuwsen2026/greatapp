-- Suspend user (Tim, 2 Dec; admin Reports list). Signed-in actions are
-- refused for a suspended account until an admin lifts it.
ALTER TABLE users ADD COLUMN IF NOT EXISTS suspended_at timestamp;
ALTER TABLE users ADD COLUMN IF NOT EXISTS suspended_reason varchar(300);
