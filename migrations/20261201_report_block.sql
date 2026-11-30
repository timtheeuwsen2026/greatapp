-- Report and block (App Store guideline 1.2): members report a message or a
-- profile, and block other members. Same tables as shared/reports.ts, for
-- running by hand instead of npm run db:push.

CREATE TABLE IF NOT EXISTS content_reports (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id varchar NOT NULL REFERENCES users(id),
  reported_user_id varchar NOT NULL REFERENCES users(id),
  target_type varchar(30) NOT NULL,
  target_id varchar NOT NULL,
  context_type varchar(30),
  context_id varchar,
  content_snapshot text NOT NULL,
  reason varchar(30) NOT NULL,
  details text,
  status varchar(20) NOT NULL DEFAULT 'open',
  handled_by varchar REFERENCES users(id) ON DELETE SET NULL,
  handled_at timestamp,
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS content_reports_status_created_idx ON content_reports (status, created_at);
CREATE INDEX IF NOT EXISTS content_reports_target_idx ON content_reports (target_type, target_id);

CREATE TABLE IF NOT EXISTS user_blocks (
  blocker_id varchar NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_id varchar NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT user_blocks_pair_pk PRIMARY KEY (blocker_id, blocked_id)
);

CREATE INDEX IF NOT EXISTS user_blocks_blocked_idx ON user_blocks (blocked_id);
