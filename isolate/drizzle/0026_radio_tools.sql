CREATE TABLE IF NOT EXISTS track_favorites (
 user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 station_id uuid NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
 track_key text NOT NULL,
 title text NOT NULL,
 artist text NOT NULL DEFAULT '',
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(user_id, station_id, track_key)
);
CREATE INDEX IF NOT EXISTS track_favorites_user_idx ON track_favorites(user_id, created_at DESC);
-- Preserve historical duplicates, but allow only one active request per normalized song.
WITH duplicates AS (
 SELECT id, row_number() OVER (PARTITION BY station_id, lower(regexp_replace(trim(track), '\s+', ' ', 'g')) ORDER BY created_at, id) AS n
 FROM song_requests WHERE status IN ('pending','approved','queued')
)
UPDATE song_requests SET status = 'rejected' WHERE id IN (SELECT id FROM duplicates WHERE n > 1);
CREATE UNIQUE INDEX IF NOT EXISTS song_requests_active_track_idx
 ON song_requests(station_id, lower(regexp_replace(trim(track), '\s+', ' ', 'g')))
 WHERE status IN ('pending','approved','queued');
