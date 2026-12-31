-- Time-based automation rules (src/lib/automations.ts): things a station does
-- on its own at a set minute of its own IANA time zone — change the public
-- theme for a holiday, queue a playlist, or play a liner at the top of every
-- hour.
--
-- `days` is a csv of weekdays 0-6 (0 = Sunday) and '' means every day.
-- When `every_hour` is true the rule fires at `at_minute` of every hour and
-- `at_hour` is ignored/NULL; otherwise it fires once a day at `at_hour:at_minute`.
-- `from_month_day`/`to_month_day` are optional 'MM-DD' bounds (a holiday window
-- such as 12-01..01-01 may wrap the new year).
CREATE TABLE IF NOT EXISTS "station_automations" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "station_id" uuid NOT NULL REFERENCES "stations"("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  "kind" text NOT NULL,
  "value" text NOT NULL,
  "days" text NOT NULL DEFAULT '',
  "at_minute" smallint NOT NULL DEFAULT 0,
  "every_hour" boolean NOT NULL DEFAULT false,
  "at_hour" smallint,
  "from_month_day" text,
  "to_month_day" text,
  "enabled" boolean NOT NULL DEFAULT true,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "station_automations_station_idx"
  ON "station_automations" ("station_id");

-- One row per rule per fired minute. The unique key is what makes a rule run
-- exactly once for a slot even when two ticks (or two processes) see the same
-- minute: the insert claims the slot, and only the tick that inserted it acts.
CREATE TABLE IF NOT EXISTS "station_automation_runs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "automation_id" uuid NOT NULL REFERENCES "station_automations"("id") ON DELETE CASCADE,
  "station_id" uuid NOT NULL REFERENCES "stations"("id") ON DELETE CASCADE,
  "slot" text NOT NULL,
  "ran_at" timestamptz NOT NULL DEFAULT now(),
  "ok" boolean NOT NULL DEFAULT true,
  "detail" text NOT NULL DEFAULT ''
);

CREATE UNIQUE INDEX IF NOT EXISTS "station_automation_runs_slot_uq"
  ON "station_automation_runs" ("automation_id", "slot");

CREATE INDEX IF NOT EXISTS "station_automation_runs_station_idx"
  ON "station_automation_runs" ("station_id", "ran_at" DESC);
