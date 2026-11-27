-- Feature pack: third-party service integrations.
-- Each integration is optional and degrades gracefully without credentials;
-- this migration only adds the storage those features need.
--   * Mux            → replay ids for recorded shows
--   * B2 / Wasabi / R2 → offsite archive status per recording
--   * beehiiv / Buttondown → newsletter subscribers (local audit + counts)
--   * Exa / status pages   → small JSON cache
--   * Fingerprint    → abuse flags for requests, chat and signup

ALTER TABLE recordings ADD COLUMN IF NOT EXISTS mux_asset_id text;
ALTER TABLE recordings ADD COLUMN IF NOT EXISTS mux_playback_id text;
ALTER TABLE recordings ADD COLUMN IF NOT EXISTS archive_status text NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS newsletter_subscribers (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    station_id uuid REFERENCES stations (id) ON DELETE CASCADE,
    email text NOT NULL,
    source text NOT NULL DEFAULT 'station-page',
    created_at timestamptz NOT NULL DEFAULT now()
);

-- One subscription per email per station (and per panel when station_id is null).
CREATE UNIQUE INDEX IF NOT EXISTS newsletter_subscribers_email_uq
    ON newsletter_subscribers (
        lower(email),
        COALESCE(station_id, '00000000-0000-0000-0000-000000000000'::uuid)
    );

CREATE TABLE IF NOT EXISTS integration_cache (
    key text PRIMARY KEY,
    payload jsonb NOT NULL,
    fetched_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS abuse_flags (
    id bigserial PRIMARY KEY,
    station_id uuid REFERENCES stations (id) ON DELETE CASCADE,
    kind text NOT NULL,
    visitor_hash text NOT NULL,
    reason text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS abuse_flags_kind_visitor_idx
    ON abuse_flags (kind, visitor_hash, created_at);
