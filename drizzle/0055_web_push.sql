-- Web Push for the panel's installable app (admins and DJs).
--
-- `web_push_subscriptions` holds one row per browser subscription (the endpoint
-- and its two keys are issued by the browser's push service, not by us). A
-- subscription belongs to an account, so signing out does not silently keep
-- alerts flowing to a shared computer: deleting a user removes its rows.
-- `wants_shift` and `wants_alerts` are the two switches shown beside the
-- "Enable alerts" button (shift reminders, stream problems).
--
-- `web_push_log` is the dedupe ledger: the scheduler claims a row before it
-- sends, and the unique index is what makes a second tick (or a second panel
-- process) skip the notification it already sent. Rows older than a week are
-- pruned by the same tick.
--
-- The VAPID key pair is not a table: it lives in `settings` under
-- `web_push_vapid` and is created on first use (src/lib/web-push.ts).
CREATE TABLE IF NOT EXISTS "web_push_subscriptions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "endpoint" text NOT NULL UNIQUE,
  "p256dh" text NOT NULL,
  "auth" text NOT NULL,
  "user_agent" text NOT NULL DEFAULT '',
  "wants_shift" boolean NOT NULL DEFAULT true,
  "wants_alerts" boolean NOT NULL DEFAULT true,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "web_push_subscriptions_user_idx"
  ON "web_push_subscriptions" ("user_id");

CREATE TABLE IF NOT EXISTS "web_push_log" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "kind" text NOT NULL,
  "dedupe_key" text NOT NULL,
  "sent_at" timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "web_push_log_dedupe_uq"
  ON "web_push_log" ("user_id", "kind", "dedupe_key");

CREATE INDEX IF NOT EXISTS "web_push_log_sent_idx"
  ON "web_push_log" ("sent_at");
