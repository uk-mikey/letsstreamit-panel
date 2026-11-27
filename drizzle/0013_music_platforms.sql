-- SoundCloud & Mixcloud per station (features 14 & 15).
--
-- The link columns are what the public station page embeds, so they are safe to
-- expose. The token columns are only needed to *publish* a station's own
-- recordings to that account, and are never rendered anywhere.
ALTER TABLE "stations" ADD COLUMN IF NOT EXISTS "soundcloud_url" text;
ALTER TABLE "stations" ADD COLUMN IF NOT EXISTS "mixcloud_url" text;
ALTER TABLE "stations" ADD COLUMN IF NOT EXISTS "soundcloud_token" text;
ALTER TABLE "stations" ADD COLUMN IF NOT EXISTS "mixcloud_token" text;
