-- Daily listener-hours and estimated transfer per station (src/lib/usage.ts).
--
-- Every other number the panel keeps about an audience is a snapshot: the
-- scheduler samples listeners once a minute and writes a row to
-- `listener_stats`. That answers "how many are listening right now" and nothing
-- about capacity — an operator asking "will this box hold 500 listeners" or
-- "which station is eating the uplink" had no figure to read.
--
-- Integrating the sample over time is what turns it into usage: listener-seconds
-- per day, and the same seconds multiplied by the station's bitrate to estimate
-- the bytes it pushed. One row per station per day keeps the table tiny (365
-- rows a year per station) and makes a month's CSV a single range scan.
--
-- Deliberately additive: a meeting of `listener_stats` is already kept, so this
-- is derived data that can be rebuilt, and an install that never upgrades the
-- scheduler keeps working with the table simply empty.
CREATE TABLE IF NOT EXISTS "station_usage" (
  "station_id" uuid NOT NULL REFERENCES "stations"("id") ON DELETE CASCADE,
  "day" date NOT NULL,
  "listener_seconds" bigint NOT NULL DEFAULT 0,
  "bytes" bigint NOT NULL DEFAULT 0,
  "peak" integer NOT NULL DEFAULT 0,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("station_id", "day")
);

CREATE INDEX IF NOT EXISTS "station_usage_day_idx" ON "station_usage" ("day");
