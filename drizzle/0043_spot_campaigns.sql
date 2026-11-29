-- Sponsorship campaigns for the AutoDJ spot scheduler (src/lib/spot-campaigns.ts).
-- A spot airs on its own interval; a campaign is what makes that inventory
-- sellable: a flight window, a daypart and a cap per day and per week, counted
-- from the proof-of-play rows the rotation engine already writes (`spot_plays`).
-- Campaigns are optional: a spot with none keeps the old "every N minutes"
-- behaviour exactly, so existing installs do not change on upgrade.
CREATE TABLE IF NOT EXISTS "spot_campaigns" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "station_id" uuid NOT NULL REFERENCES "stations"("id") ON DELETE CASCADE,
  "spot_id" uuid NOT NULL REFERENCES "spots"("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  "sponsor" text NOT NULL DEFAULT '',
  "starts_at" timestamp with time zone,
  "ends_at" timestamp with time zone,
  "max_per_day" integer NOT NULL DEFAULT 0,
  "max_per_week" integer NOT NULL DEFAULT 0,
  "start_minute" integer NOT NULL DEFAULT 0,
  "end_minute" integer NOT NULL DEFAULT 1440,
  "active" boolean NOT NULL DEFAULT true,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "spot_campaigns_station_idx" ON "spot_campaigns" ("station_id");
CREATE INDEX IF NOT EXISTS "spot_campaigns_spot_idx" ON "spot_campaigns" ("spot_id");
