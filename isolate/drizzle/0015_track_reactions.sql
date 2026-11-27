-- 0015_track_reactions.sql
-- Listener "hype": a signed-in listener marks the track that is on air right
-- now. One row per (station, listener, track), so a track's hype count is a
-- count of distinct listeners rather than a count of button presses — a
-- listener cannot inflate a chart by tapping twice, and un-hyping removes the
-- row instead of leaving a tombstone behind.
--
-- track_key is the normalised "artist|title" produced by
-- src/lib/hype.ts#normalizeTrackKey. Storing the key (rather than matching on
-- the raw engine metadata) is what makes "Artist - Title", "artist — title"
-- and "ARTIST – Title" land on the same chart row instead of three.
-- title/artist are the display copy exactly as first hyped.

CREATE TABLE IF NOT EXISTS track_reactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  station_id uuid NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  track_key text NOT NULL,
  title text NOT NULL,
  artist text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

-- The toggle is an upsert on this pair, and it is also what enforces
-- "one hype per listener per track".
CREATE UNIQUE INDEX IF NOT EXISTS track_reactions_pair_idx
  ON track_reactions (station_id, user_id, track_key);

-- Chart queries: "top hyped for this station over the last N days".
CREATE INDEX IF NOT EXISTS track_reactions_station_idx
  ON track_reactions (station_id, created_at);
