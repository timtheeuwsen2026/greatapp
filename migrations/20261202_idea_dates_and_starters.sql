-- Ideas with date options people vote on (Tim, 30 Nov; boards L1b, U8, SW4),
-- and platform starter ideas with no host yet (boards ST1, ST2).

ALTER TABLE collab_ideas ADD COLUMN IF NOT EXISTS date_options jsonb DEFAULT '[]'::jsonb;
ALTER TABLE collab_ideas ADD COLUMN IF NOT EXISTS chosen_option_id varchar(40);
ALTER TABLE collab_ideas ADD COLUMN IF NOT EXISTS is_starter boolean NOT NULL DEFAULT false;
ALTER TABLE collab_ideas ADD COLUMN IF NOT EXISTS host_user_id varchar REFERENCES users(id);

ALTER TABLE idea_joins ADD COLUMN IF NOT EXISTS picked_option_ids jsonb DEFAULT '[]'::jsonb;

CREATE INDEX IF NOT EXISTS collab_ideas_starter_idx ON collab_ideas (is_starter) WHERE is_starter;

-- Repeat moves to the event builder (board BuildDate): saved on the draft,
-- turned into one event per repeat when it is published.
ALTER TABLE experience_drafts ADD COLUMN IF NOT EXISTS repeat varchar(20);
ALTER TABLE experience_drafts ADD COLUMN IF NOT EXISTS repeat_until timestamp;
