-- Insights pack (src/lib/tune-out.ts, sponsor-portal.ts, digest.ts,
-- listen-later.ts, library-qc.ts, rights.ts, harmonic.ts).
--
-- Everything here is additive: no existing column changes meaning, and every
-- CREATE is IF NOT EXISTS so an install that already ran a newer file keeps
-- working.

-- Listener sessions: one row per listening session that ended, written by the
-- public player (src/components/radio-player.tsx → POST /api/stations/<id>/tune-out).
-- It exists to answer the one question listener counts cannot: *when* people
-- leave. `session_key` is a random id the browser makes, unique per station, so
-- a retried beacon updates nothing and a duplicated one is ignored.
--
--   * `seconds` is how long the session actually played audio.
--   * `track_*` is what was on air when it ended, `track_offset_secs` how far
--     into that track the listener was — the difference between "they left
--     after four minutes" and "they left in the intro".
--   * `reason` is 'closed' | 'paused' | 'hidden' | 'stop' — diagnostic only.
CREATE TABLE IF NOT EXISTS listener_sessions (
  id bigserial PRIMARY KEY,
  station_id uuid NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
  session_key text NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz NOT NULL DEFAULT now(),
  seconds integer NOT NULL DEFAULT 0,
  track_title text NOT NULL DEFAULT '',
  track_artist text NOT NULL DEFAULT '',
  track_offset_secs integer NOT NULL DEFAULT 0,
  reason text NOT NULL DEFAULT 'closed'
);
CREATE UNIQUE INDEX IF NOT EXISTS listener_sessions_key_uq ON listener_sessions(station_id, session_key);
CREATE INDEX IF NOT EXISTS listener_sessions_station_idx ON listener_sessions(station_id, ended_at);

-- Sponsor portal links (src/lib/sponsor-portal.ts): a read-only report a sponsor
-- can open without an account. Only the SHA-256 of the token is stored — the raw
-- value is shown once, exactly like an API key or a transfer link.
CREATE TABLE IF NOT EXISTS sponsor_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  station_id uuid NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  sponsor text NOT NULL,
  contact_note text NOT NULL DEFAULT '',
  include_jingles boolean NOT NULL DEFAULT true,
  -- CSV of the spots this link reports on. Empty means "every sponsor spot on
  -- the station", which is what an owner sends before splitting sponsors out.
  spot_ids text NOT NULL DEFAULT '',
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  revoked_at timestamptz,
  last_viewed_at timestamptz,
  view_count integer NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS sponsor_links_station_idx ON sponsor_links(station_id, created_at);

-- Scheduled station email (src/lib/digest.ts). One row per station: the weekly
-- listener digest and the monthly rights report are the same machinery — a
-- switch, a time to send, and when it last went out — so they share a row
-- rather than a table each. `digest_day` is 0=Monday .. 6=Sunday, matching shows.
CREATE TABLE IF NOT EXISTS station_email_jobs (
  station_id uuid PRIMARY KEY REFERENCES stations(id) ON DELETE CASCADE,
  digest_enabled boolean NOT NULL DEFAULT false,
  digest_day integer NOT NULL DEFAULT 1,
  digest_hour integer NOT NULL DEFAULT 9,
  digest_last_sent_at timestamptz,
  rights_enabled boolean NOT NULL DEFAULT false,
  rights_last_sent_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Listen later (src/lib/listen-later.ts): a signed-in listener's own queue.
-- `ref_id` is the episode/recording id (or a track's normalised title) and is
-- unique per user, so saving twice is idempotent. `href` is stored rather than
-- recomputed because an episode's page can vanish with its recording; a queued
-- entry has to keep pointing somewhere, or say it is gone.
CREATE TABLE IF NOT EXISTS listen_later (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  station_id uuid REFERENCES stations(id) ON DELETE CASCADE,
  kind text NOT NULL DEFAULT 'episode',
  ref_id text NOT NULL,
  title text NOT NULL,
  subtitle text NOT NULL DEFAULT '',
  href text NOT NULL,
  offline_url text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS listen_later_uq ON listen_later(user_id, kind, ref_id);
CREATE INDEX IF NOT EXISTS listen_later_user_idx ON listen_later(user_id, created_at);

-- Library QC (src/lib/library-qc.ts): the result of looking at a file itself.
-- `issues` is a comma-separated set from a fixed list (no-title, no-artist,
-- lead-silence, tail-silence, quiet, duplicate, unreadable) so the counts can be
-- grouped without parsing prose; the measurements are kept beside it so a track
-- that was "quiet" can be re-checked after a re-encode.
CREATE TABLE IF NOT EXISTS media_qc (
  media_id uuid PRIMARY KEY REFERENCES media_files(id) ON DELETE CASCADE,
  station_id uuid NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
  checked_at timestamptz NOT NULL DEFAULT now(),
  issues text NOT NULL DEFAULT '',
  lead_silence_secs integer,
  tail_silence_secs integer,
  peak_db real,
  note text NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS media_qc_station_idx ON media_qc(station_id, checked_at);

-- Track identifiers & analysis (features: rights reporting + harmonic rotation).
-- `isrc` comes from the file's own tags when it has them; `bpm`/`musical_key`
-- likewise. NULL means "not known", never "no BPM" — the rotation treats
-- unknown tracks as neutral instead of excluding them.
ALTER TABLE media_files ADD COLUMN IF NOT EXISTS isrc text;
ALTER TABLE media_files ADD COLUMN IF NOT EXISTS bpm integer;
ALTER TABLE media_files ADD COLUMN IF NOT EXISTS musical_key text;

-- Harmonic flow: when on, the rotation window is ordered so consecutive tracks
-- sit close in tempo and in a compatible key (src/lib/harmonic.ts). Off by
-- default — an unanalysed library has nothing to order by.
ALTER TABLE rotation_rules ADD COLUMN IF NOT EXISTS harmonic_flow boolean NOT NULL DEFAULT false;
