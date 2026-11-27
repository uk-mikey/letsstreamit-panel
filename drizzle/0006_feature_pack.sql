-- 0006_feature_pack.sql — LetsStreamIt feature pack
-- Recently played history, webhooks, DJ shows, song requests, rotation rules,
-- sponsor/jingle spots, voice tracks, API keys, health events, tips, backups,
-- per-listener geo/referrer hits, and playback/monetisation station columns.

-- Station playback & access settings -----------------------------------------
ALTER TABLE stations ADD COLUMN IF NOT EXISTS crossfade integer NOT NULL DEFAULT 0;        -- seconds, 0 = off
ALTER TABLE stations ADD COLUMN IF NOT EXISTS normalize boolean NOT NULL DEFAULT false;   -- ReplayGain loudness normalisation
ALTER TABLE stations ADD COLUMN IF NOT EXISTS no_repeat_minutes integer NOT NULL DEFAULT 0; -- 0 = off
ALTER TABLE stations ADD COLUMN IF NOT EXISTS subscriber_only boolean NOT NULL DEFAULT false;
ALTER TABLE stations ADD COLUMN IF NOT EXISTS ladder text NOT NULL DEFAULT '';            -- csv of kbps renditions, '' = off

-- DJ profile bio (role text already supports 'dj') -----------------------------
ALTER TABLE users ADD COLUMN IF NOT EXISTS bio text NOT NULL DEFAULT '';

-- Recently played / top tracks -----------------------------------------------
CREATE TABLE IF NOT EXISTS track_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  station_id uuid NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
  title text NOT NULL,
  artist text,
  source text NOT NULL DEFAULT 'autodj',   -- 'autodj' | 'live'
  duration_secs integer,
  started_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS track_history_station_ts_idx ON track_history (station_id, started_at DESC);

-- Outbound webhooks (Discord, Telegram, custom) -------------------------------
CREATE TABLE IF NOT EXISTS webhooks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  station_id uuid NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
  url text NOT NULL,
  secret text,
  events text NOT NULL DEFAULT 'track',    -- csv: track | go_live | offline
  enabled boolean NOT NULL DEFAULT true,
  last_status text,
  last_fired_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS webhooks_station_idx ON webhooks (station_id);

-- DJ show schedule (weekly recurrence) ----------------------------------------
CREATE TABLE IF NOT EXISTS shows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  station_id uuid NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  day_of_week integer NOT NULL,            -- 0=Monday .. 6=Sunday
  start_minute integer NOT NULL,           -- minutes from midnight (station-local)
  end_minute integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS shows_station_idx ON shows (station_id);

-- Song requests ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS song_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  station_id uuid NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
  track text NOT NULL,
  requested_by text NOT NULL DEFAULT '',
  note text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'pending',  -- pending | approved | rejected | played
  created_at timestamptz NOT NULL DEFAULT now(),
  played_at timestamptz
);
CREATE INDEX IF NOT EXISTS song_requests_station_idx ON song_requests (station_id, status);

-- Rotation rules (dayparted, weighted playlists) ------------------------------
CREATE TABLE IF NOT EXISTS rotation_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  station_id uuid NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
  playlist_id uuid REFERENCES playlists(id) ON DELETE CASCADE,  -- null = all media
  weight integer NOT NULL DEFAULT 1,
  start_minute integer NOT NULL DEFAULT 0,
  end_minute integer NOT NULL DEFAULT 1440,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS rotation_rules_station_idx ON rotation_rules (station_id);

-- Sponsor / jingle spots ------------------------------------------------------
CREATE TABLE IF NOT EXISTS spots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  station_id uuid NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
  media_id uuid NOT NULL REFERENCES media_files(id) ON DELETE CASCADE,
  kind text NOT NULL DEFAULT 'sponsor',    -- sponsor | jingle
  interval_minutes integer NOT NULL DEFAULT 30,
  plays integer NOT NULL DEFAULT 0,
  last_played_at timestamptz,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS spots_station_idx ON spots (station_id);

-- Voice tracks (DJ drops between music) ---------------------------------------
CREATE TABLE IF NOT EXISTS voice_tracks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  station_id uuid NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
  media_id uuid NOT NULL REFERENCES media_files(id) ON DELETE CASCADE,
  title text NOT NULL DEFAULT '',
  interval_tracks integer NOT NULL DEFAULT 5,
  plays integer NOT NULL DEFAULT 0,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS voice_tracks_station_idx ON voice_tracks (station_id);

-- Public/reader API keys ------------------------------------------------------
CREATE TABLE IF NOT EXISTS api_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  station_id uuid REFERENCES stations(id) ON DELETE CASCADE,   -- null = all user's stations
  name text NOT NULL,
  key_hash text NOT NULL UNIQUE,
  prefix text NOT NULL,
  scopes text NOT NULL DEFAULT 'read',     -- csv: read | stats | history
  last_used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS api_keys_user_idx ON api_keys (user_id);

-- Stream health events --------------------------------------------------------
CREATE TABLE IF NOT EXISTS health_events (
  id bigserial PRIMARY KEY,
  station_id uuid NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
  ts timestamptz NOT NULL DEFAULT now(),
  kind text NOT NULL,                      -- down | recovered | restarted | alerted
  detail text NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS health_events_station_ts_idx ON health_events (station_id, ts DESC);

-- Tips / donations ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tips (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  station_id uuid NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
  show_id uuid REFERENCES shows(id) ON DELETE SET NULL,
  amount_cents integer NOT NULL,
  currency text NOT NULL DEFAULT 'usd',
  supporter_name text NOT NULL DEFAULT '',
  message text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'pending',  -- pending | paid | refunded
  stripe_session_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS tips_station_idx ON tips (station_id);

-- Backup archive log ----------------------------------------------------------
CREATE TABLE IF NOT EXISTS backups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  filename text NOT NULL,
  size_bytes bigint NOT NULL DEFAULT 0,
  kind text NOT NULL DEFAULT 'full',       -- full | db
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Per-listener hits for geo/referrer analytics --------------------------------
CREATE TABLE IF NOT EXISTS listener_hits (
  id bigserial PRIMARY KEY,
  station_id uuid NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
  ts timestamptz NOT NULL DEFAULT now(),
  country text,
  referrer text
);
CREATE INDEX IF NOT EXISTS listener_hits_station_ts_idx ON listener_hits (station_id, ts DESC);
