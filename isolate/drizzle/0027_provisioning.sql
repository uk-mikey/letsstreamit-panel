-- Provisioning API (src/lib/provisioning.ts) — the tables behind the billing
-- platform modules under billing/ (WHMCS, Blesta, HostBill, Upmind, ClientExec,
-- FOSSBilling).
--
-- provisioned_services maps (panel, external_id) — the id the billing panel
-- uses for a sold service — to the local account and station it owns. The
-- unique index is what makes a repeated `create` idempotent instead of a second
-- station nobody is paying for.
--
-- station_id is nullable and ON DELETE SET NULL: terminating a service deletes
-- the station, and the row must survive that so a cancellation stays visible
-- rather than looking like a service that never existed.
CREATE TABLE IF NOT EXISTS provisioned_services (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  panel text NOT NULL,
  external_id text NOT NULL,
  label text NOT NULL DEFAULT '',
  client_email text NOT NULL DEFAULT '',
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  station_id uuid REFERENCES stations(id) ON DELETE SET NULL,
  package text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'active',
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  suspended_at timestamptz,
  terminated_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS provisioned_services_external_uq
  ON provisioned_services(panel, external_id);
CREATE INDEX IF NOT EXISTS provisioned_services_station_idx ON provisioned_services(station_id);
CREATE INDEX IF NOT EXISTS provisioned_services_user_idx ON provisioned_services(user_id);

-- The audit trail: every action a billing platform sent, refusals included.
CREATE TABLE IF NOT EXISTS provisioning_events (
  id bigserial PRIMARY KEY,
  service_id uuid REFERENCES provisioned_services(id) ON DELETE SET NULL,
  panel text NOT NULL DEFAULT '',
  external_id text NOT NULL DEFAULT '',
  action text NOT NULL,
  ok boolean NOT NULL DEFAULT true,
  message text NOT NULL DEFAULT '',
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS provisioning_events_created_idx ON provisioning_events(created_at DESC);
