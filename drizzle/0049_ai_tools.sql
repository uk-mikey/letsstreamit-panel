-- AI tools: the digest intro switch and the AutoDJ action audit.
--
-- ai_summary is opt-in per station. When it is on and the owner has a working
-- AI key, the weekly digest gains a two-sentence intro written at send time.
--
-- ai_action_log records every AutoDJ start/stop/restart that a person confirmed
-- from the assistant. The model only proposes; this table is written by the
-- confirm route, after the same permission checks the Broadcast controls use.

ALTER TABLE "station_email_jobs"
  ADD COLUMN IF NOT EXISTS "ai_summary" boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS "ai_action_log" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "station_id" uuid NOT NULL REFERENCES "stations"("id") ON DELETE CASCADE,
  "action" text NOT NULL,
  "ok" boolean NOT NULL DEFAULT false,
  "detail" text NOT NULL DEFAULT '',
  "created_at" timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "ai_action_log_user_idx" ON "ai_action_log" ("user_id");
CREATE INDEX IF NOT EXISTS "ai_action_log_station_idx" ON "ai_action_log" ("station_id");
