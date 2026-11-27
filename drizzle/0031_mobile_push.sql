-- Mobile push (src/lib/push.ts, src/lib/push-shared.ts).
--
-- The panel's listener mobile app needs two things the public API did not have:
-- somewhere for an install to say "this device wants these notifications", and a
-- record of what the panel actually pushed. Two tables, because those are two
-- different questions — "who is reachable" and "what did we send" — and mixing
-- them would make deleting a device erase the audit trail of the sends it was in.
--
-- push_devices: one row per app install.
--
--   * `token` is the device's own APNs/FCM token, unique across the table: the
--     same phone re-registering updates its row, and a phone handed to another
--     listener moves to that listener instead of leaving a second row that would
--     push to the wrong person. It is the one value the API never returns in
--     full (only a mask), because a leaked token is a way to send somebody a
--     notification that appears to come from this station's app.
--   * `events` and `stations` are the device's own preferences, stored as the
--     CSV the routes read — the same shape api_keys.scopes uses. `'*'` means
--     "everything, including whatever is added later", which is deliberately
--     different from a CSV listing today's values: an event added in a future
--     version should reach the listeners who never opted out, instead of being
--     silently dropped by a snapshot taken before it existed.
--   * `enabled` is the listener's master switch. Off keeps the row (and its
--     preferences) so switching back on does not have to rediscover them.
--
-- push_notifications: one row per send, with the counts and the per-device
-- result. `transport` records how it went out — 'knock' when the panel pushed
-- through the configured notification service, 'log' when it had nowhere to
-- send it, which is the state of every install until the credentials are saved.
-- A 'log' row is not a failure: it is the same contract src/lib/notify.ts keeps
-- for mail, so the feature is usable and inspectable with nothing configured.
--
-- `station_id` cascades with the station (a deleted station's pushes are about
-- nothing), while `user_id` is SET NULL: an account deleted after sending should
-- not erase what was sent from the station it no longer owns.
CREATE TABLE IF NOT EXISTS push_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token text NOT NULL,
  platform text NOT NULL DEFAULT 'unknown',
  app text NOT NULL DEFAULT '',
  device_name text NOT NULL DEFAULT '',
  app_version text NOT NULL DEFAULT '',
  events text NOT NULL DEFAULT '*',
  stations text NOT NULL DEFAULT '*',
  enabled boolean NOT NULL DEFAULT true,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS push_devices_token_uq ON push_devices (token);
CREATE INDEX IF NOT EXISTS push_devices_user_idx ON push_devices (user_id);

CREATE TABLE IF NOT EXISTS push_notifications (
  id bigserial PRIMARY KEY,
  station_id uuid REFERENCES stations(id) ON DELETE CASCADE,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  event text NOT NULL,
  title text NOT NULL,
  body text NOT NULL DEFAULT '',
  data text NOT NULL DEFAULT '{}',
  audience text NOT NULL DEFAULT 'subscribers',
  transport text NOT NULL DEFAULT 'log',
  targeted integer NOT NULL DEFAULT 0,
  delivered integer NOT NULL DEFAULT 0,
  failed integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'sent',
  detail text NOT NULL DEFAULT '',
  results text NOT NULL DEFAULT '[]',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS push_notifications_station_idx ON push_notifications (station_id, created_at);
CREATE INDEX IF NOT EXISTS push_notifications_created_idx ON push_notifications (created_at);
