-- 0016_hype_events.sql
-- The ledger behind the per-listener hype rate limit (src/lib/hype-limit.ts).
--
-- Why a separate table instead of counting track_reactions:
--   * un-hyping *deletes* its reaction row, so a toggle loop
--     (hype → un-hype → hype → …) leaves no trace in track_reactions and a
--     row-count limit would never see the churn — yet every one of those
--     writes costs a database round trip and, for the adding half, an engine
--     probe on the station's own streaming server;
--   * track_reactions only records what currently stands, while a limit needs
--     to know what was *attempted*.
--
-- One row per write attempt: 'hype', 'unhype', or 'blocked' for a request the
-- limit refused. Counting only 'hype' is what makes the limit measure real
-- hypes, while the refusals stay visible to the operator.
--
-- station_id is ON DELETE SET NULL so the record survives the station being
-- deleted — an audit trail that disappears with its subject is not an audit
-- trail. Rows are pruned to the retention window per listener on each write
-- (see HYPE_LEDGER_RETENTION_DAYS).

CREATE TABLE IF NOT EXISTS hype_events (
  id bigserial PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  station_id uuid REFERENCES stations(id) ON DELETE SET NULL,
  track_key text NOT NULL,
  action text NOT NULL, -- 'hype' | 'unhype' | 'blocked'
  ts timestamptz NOT NULL DEFAULT now()
);

-- The limit check: "how many hypes has this listener cast since <t>".
CREATE INDEX IF NOT EXISTS hype_events_user_ts_idx ON hype_events (user_id, ts);

-- Retention pruning and the panel-wide refused-writes figure.
CREATE INDEX IF NOT EXISTS hype_events_ts_idx ON hype_events (ts);
