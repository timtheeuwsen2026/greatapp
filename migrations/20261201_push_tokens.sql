-- Personal app notifications: one row per phone with the Great app, linked to
-- the member signed in on it. Same table as shared/pushTokens.ts, for running
-- by hand instead of npm run db:push.

CREATE TABLE IF NOT EXISTS push_tokens (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  token varchar(4096) NOT NULL UNIQUE,
  user_id varchar NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  platform varchar NOT NULL,
  created_at timestamp DEFAULT now(),
  updated_at timestamp DEFAULT now()
);

CREATE INDEX IF NOT EXISTS push_tokens_user_idx ON push_tokens (user_id);
