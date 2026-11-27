-- Portable station packages (src/lib/transfer.ts).
--
-- One row per publish link an owner creates: the token is stored hashed (the
-- raw value is shown once, like a crew invite), carries the choice to include
-- secrets, and can expire or be revoked so a link handed to another host stops
-- working without touching the station.
CREATE TABLE IF NOT EXISTS station_transfer_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  station_id uuid NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  label text NOT NULL DEFAULT '',
  include_secrets boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  revoked_at timestamptz,
  last_used_at timestamptz,
  use_count integer NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS station_transfer_links_station_idx ON station_transfer_links(station_id, created_at DESC);
