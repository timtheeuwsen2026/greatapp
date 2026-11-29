-- "Post idea" and "I'm in" (Tim, 29 Nov; boards U2f and PL1).
-- An idea can be shown to people on Events, and anyone can say they're in.

ALTER TABLE collab_ideas ADD COLUMN IF NOT EXISTS open_to_people boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS idea_joins (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  collab_idea_id varchar NOT NULL REFERENCES collab_ideas(id) ON DELETE CASCADE,
  user_id varchar NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamp DEFAULT now(),
  CONSTRAINT idea_joins_one_per_person UNIQUE (collab_idea_id, user_id)
);

CREATE INDEX IF NOT EXISTS idea_joins_user_idx ON idea_joins (user_id);
CREATE INDEX IF NOT EXISTS collab_ideas_open_to_people_idx ON collab_ideas (open_to_people) WHERE open_to_people;

-- Swipe right on Events (Cards view) saves the event to Plan.
CREATE TABLE IF NOT EXISTS saved_events (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id varchar NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  experience_id varchar NOT NULL REFERENCES experiences(id) ON DELETE CASCADE,
  created_at timestamp DEFAULT now(),
  CONSTRAINT saved_events_one_per_person UNIQUE (user_id, experience_id)
);

CREATE INDEX IF NOT EXISTS saved_events_user_idx ON saved_events (user_id);
