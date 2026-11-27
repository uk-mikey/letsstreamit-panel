CREATE TABLE IF NOT EXISTS plugin_states (
 plugin text PRIMARY KEY,
 state jsonb NOT NULL DEFAULT '{}',
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS plugin_log (
 id bigserial PRIMARY KEY,
 plugin text NOT NULL,
 message text NOT NULL,
 data text NOT NULL DEFAULT '',
 ts timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS plugin_log_plugin_ts_idx ON plugin_log(plugin, ts DESC);
