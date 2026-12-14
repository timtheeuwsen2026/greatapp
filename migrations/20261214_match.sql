-- Match (Tim, 14 Dec; points 79 and 79a): one swipe stack for every partner.
-- Idempotent: runs on every boot.

-- A swipe right opens a deal room about the match itself (a venue, a
-- community, a brand, a promoter or an event). Collab ideas keep their own
-- subject.
ALTER TYPE deal_room_subject ADD VALUE IF NOT EXISTS 'match';

-- A venue with "Ask me first" on: the match is a request until it accepts.
ALTER TABLE deal_rooms ADD COLUMN IF NOT EXISTS match_status varchar(20);

-- What a person did with a card: a skip keeps it out of their stack.
CREATE TABLE IF NOT EXISTS match_decisions (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id varchar NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  card_type varchar(30) NOT NULL,
  card_id varchar NOT NULL,
  decision varchar(10) NOT NULL,
  room_id varchar REFERENCES deal_rooms(id) ON DELETE SET NULL,
  created_at timestamp DEFAULT now(),
  CONSTRAINT match_decisions_user_card_unique UNIQUE (user_id, card_type, card_id)
);
CREATE INDEX IF NOT EXISTS match_decisions_user_idx ON match_decisions (user_id);
