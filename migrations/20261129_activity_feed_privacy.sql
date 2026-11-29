-- "Show me in the Activity feed" (/community, board PL2, 29 Nov 2026).
-- On by default: false here means the person is shown. Runs on every boot.
ALTER TABLE users ADD COLUMN IF NOT EXISTS hide_from_activity boolean NOT NULL DEFAULT false;
