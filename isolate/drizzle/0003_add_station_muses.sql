ALTER TABLE "stations" ADD COLUMN IF NOT EXISTS "muses_enabled" boolean NOT NULL DEFAULT false;
ALTER TABLE "stations" ADD COLUMN IF NOT EXISTS "muses_skin" text NOT NULL DEFAULT 'mcclean';
ALTER TABLE "stations" ADD COLUMN IF NOT EXISTS "muses_volume" integer NOT NULL DEFAULT 80;
ALTER TABLE "stations" ADD COLUMN IF NOT EXISTS "muses_autoplay" boolean NOT NULL DEFAULT false;
