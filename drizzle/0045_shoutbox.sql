-- The listener shoutbox: a moderated box on the station's public page.
--
-- `chat_messages` has existed since 0007 (it was the live chat of the removed
-- feature) with `hidden`, `pinned` and, from 0038, `department`. Moderation
-- needs one state per message rather than a boolean, so `status` is added and
-- becomes the only state the panel reads or writes. The old `hidden` flag is
-- carried into it once, then dropped together with the room columns: nothing in
-- the panel has read or written them since the live chat was removed, and the
-- shoutbox is one room.
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'visible';
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS moderated_at timestamptz;

-- Carried before the column goes, so a message hidden under the old chat stays
-- hidden rather than reappearing on upgrade. The existence test is what makes
-- this file safe to run again if a database ever loses its migration tracker:
-- the UPDATE would otherwise fail on the column this file has already dropped.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'chat_messages' AND column_name = 'hidden'
  ) THEN
    UPDATE chat_messages SET status = 'hidden' WHERE hidden = true AND status = 'visible';
  END IF;
END $$;
ALTER TABLE chat_messages DROP COLUMN IF EXISTS hidden;
ALTER TABLE chat_messages DROP COLUMN IF EXISTS department;
ALTER TABLE stations DROP COLUMN IF EXISTS chat_departments;
ALTER TABLE chat_messages DROP COLUMN IF EXISTS ip_hash;

-- The box reads "newest visible first", and the moderator reads "pending first";
-- one index serves both. It replaces the old (station, created_at) index rather
-- than adding to it.
DROP INDEX IF EXISTS chat_messages_station_idx;
CREATE INDEX IF NOT EXISTS chat_messages_queue_idx ON chat_messages(station_id, status, created_at DESC);

-- The old column was created with DEFAULT true when the first chat was written,
-- and the feature was then removed. Carrying that stale default over would put a
-- public box on every existing station on upgrade — the opposite of consent.
-- The shoutbox is opt-in, so this introduction is where the stale `true` goes.
ALTER TABLE stations ALTER COLUMN chat_enabled SET DEFAULT false;
UPDATE stations SET chat_enabled = false;

-- Pre-moderated by default: turning the box on must not publish anything unseen.
ALTER TABLE stations ADD COLUMN IF NOT EXISTS chat_moderation text NOT NULL DEFAULT 'all';
-- Seconds between one visitor's posts. 0 = off; the panel clamps to 300.
ALTER TABLE stations ADD COLUMN IF NOT EXISTS chat_slow_mode integer NOT NULL DEFAULT 10;
-- The name the station posts as ('' = the station's own name).
ALTER TABLE stations ADD COLUMN IF NOT EXISTS chat_username text NOT NULL DEFAULT '';
-- `chat_departments` from 0038 is dropped above for the same reason as the
-- message rooms: the shoutbox is one box, not a room picker.
