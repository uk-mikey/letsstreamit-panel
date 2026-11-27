-- Feature pack 2: listener memberships, show recordings/episodes, live chat,
-- clips, listener follows, request voting, sponsor reporting, relay nodes,
-- error tracking, notification log and off-site backup status.

CREATE TABLE IF NOT EXISTS membership_tiers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  station_id uuid NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
  name text NOT NULL,
  price_cents integer NOT NULL,
  interval text NOT NULL DEFAULT 'month',
  perks text NOT NULL DEFAULT '',
  stripe_price_id text,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS membership_tiers_station_idx ON membership_tiers(station_id);

CREATE TABLE IF NOT EXISTS memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  station_id uuid NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
  tier_id uuid REFERENCES membership_tiers(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'active',
  stripe_customer_id text,
  stripe_subscription_id text,
  current_period_end timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS memberships_station_idx ON memberships(station_id, status);
CREATE INDEX IF NOT EXISTS memberships_user_idx ON memberships(user_id);

CREATE TABLE IF NOT EXISTS recordings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  station_id uuid NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
  show_id uuid REFERENCES shows(id) ON DELETE SET NULL,
  title text NOT NULL,
  file_path text NOT NULL,
  remote_key text,
  size_bytes integer NOT NULL DEFAULT 0,
  duration_secs integer,
  status text NOT NULL DEFAULT 'ready',
  transcript text,
  summary text,
  topics text,
  transcript_status text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS recordings_station_idx ON recordings(station_id, created_at);

CREATE TABLE IF NOT EXISTS clips (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  station_id uuid NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
  recording_id uuid REFERENCES recordings(id) ON DELETE CASCADE,
  title text NOT NULL,
  start_secs integer NOT NULL DEFAULT 0,
  end_secs integer NOT NULL DEFAULT 0,
  file_path text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS clips_station_idx ON clips(station_id, created_at);

CREATE TABLE IF NOT EXISTS chat_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  station_id uuid NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  name text NOT NULL DEFAULT '',
  body text NOT NULL,
  hidden boolean NOT NULL DEFAULT false,
  pinned boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chat_messages_station_idx ON chat_messages(station_id, created_at);

CREATE TABLE IF NOT EXISTS station_follows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  station_id uuid NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
  notify_shows boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(user_id, station_id)
);

CREATE TABLE IF NOT EXISTS artist_follows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  artist text NOT NULL,
  station_id uuid REFERENCES stations(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(user_id, artist)
);

CREATE TABLE IF NOT EXISTS request_votes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES song_requests(id) ON DELETE CASCADE,
  voter_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(request_id, voter_key)
);

CREATE TABLE IF NOT EXISTS spot_plays (
  id bigserial PRIMARY KEY,
  spot_id uuid NOT NULL REFERENCES spots(id) ON DELETE CASCADE,
  station_id uuid NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
  ts timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS spot_plays_station_ts_idx ON spot_plays(station_id, ts);

CREATE TABLE IF NOT EXISTS station_relays (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  station_id uuid NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
  name text NOT NULL,
  host text NOT NULL,
  port integer NOT NULL DEFAULT 8000,
  mount text NOT NULL DEFAULT '/stream',
  password text NOT NULL,
  status text NOT NULL DEFAULT 'unknown',
  last_checked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS error_events (
  id bigserial PRIMARY KEY,
  level text NOT NULL DEFAULT 'error',
  message text NOT NULL,
  stack text,
  context text,
  path text,
  ts timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS error_events_ts_idx ON error_events(ts);

CREATE TABLE IF NOT EXISTS notification_log (
  id bigserial PRIMARY KEY,
  event text NOT NULL,
  recipient text,
  channel text NOT NULL DEFAULT 'log',
  payload text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'logged',
  ts timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS notification_log_ts_idx ON notification_log(ts);

ALTER TABLE stations ADD COLUMN IF NOT EXISTS record_shows boolean NOT NULL DEFAULT false;
ALTER TABLE stations ADD COLUMN IF NOT EXISTS chat_enabled boolean NOT NULL DEFAULT true;
ALTER TABLE backups ADD COLUMN IF NOT EXISTS remote_status text NOT NULL DEFAULT '';
