-- Delivery log for station webhooks (src/lib/webhooks.ts): every attempt is
-- recorded so the Integrations tab can show what actually left the server,
-- including retries and the receiver's response.
CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id bigserial PRIMARY KEY,
  webhook_id uuid NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
  station_id uuid NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
  event text NOT NULL,
  attempt integer NOT NULL DEFAULT 1,
  ok boolean NOT NULL,
  status integer,
  duration_ms integer,
  response text,
  error text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS webhook_deliveries_hook_idx
  ON webhook_deliveries (webhook_id, created_at DESC);
CREATE INDEX IF NOT EXISTS webhook_deliveries_station_idx
  ON webhook_deliveries (station_id, created_at DESC);
