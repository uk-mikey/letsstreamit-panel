-- Station groups: one owner groups several of their stations so one playlist,
-- schedule, rotation or live source is applied to all of them at once.
--
-- A group is owned by one account and may only contain that account's own
-- stations (checked in src/lib/station-groups.ts). `main_station_id` is the
-- station the other members fall back to when their own AutoDJ has nothing to
-- play; it is NULL until one of the members is picked, and SET NULL when that
-- station is deleted rather than dropping the whole group with it.
CREATE TABLE IF NOT EXISTS "station_groups" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  "main_station_id" uuid REFERENCES "stations"("id") ON DELETE SET NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "station_groups_user_idx" ON "station_groups" ("user_id");

CREATE TABLE IF NOT EXISTS "station_group_members" (
  "group_id" uuid NOT NULL REFERENCES "station_groups"("id") ON DELETE CASCADE,
  "station_id" uuid NOT NULL REFERENCES "stations"("id") ON DELETE CASCADE,
  PRIMARY KEY ("group_id", "station_id")
);

CREATE INDEX IF NOT EXISTS "station_group_members_station_idx" ON "station_group_members" ("station_id");
