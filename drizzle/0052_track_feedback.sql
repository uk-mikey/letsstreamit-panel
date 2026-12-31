-- Rotation feedback: listeners like, skip or dislike the track that is on air,
-- and the AutoDJ moves liked tracks up the rotation and skipped ones down.
--
-- One row per (station, listener, track): a listener changes their mind by
-- voting again (the row is updated in place), so a single person cannot fill
-- the table or swing one track's score by clicking repeatedly. The listener is
-- only ever a hash of the request address and browser, never a stored address.
-- Votes stop counting 30 days after they were last changed.
CREATE TABLE IF NOT EXISTS "track_feedback" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "station_id" uuid NOT NULL REFERENCES "stations"("id") ON DELETE CASCADE,
  "media_id" uuid REFERENCES "media_files"("id") ON DELETE SET NULL,
  "track_key" text NOT NULL,
  "vote" text NOT NULL CHECK ("vote" IN ('like', 'skip', 'dislike')),
  "voter_hash" text NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);

-- The conflict target of the vote upsert.
CREATE UNIQUE INDEX IF NOT EXISTS "track_feedback_vote_idx"
  ON "track_feedback" ("station_id", "voter_hash", "track_key");

-- The rotation's read: this station's votes inside the scoring window.
CREATE INDEX IF NOT EXISTS "track_feedback_station_idx"
  ON "track_feedback" ("station_id", "updated_at");
