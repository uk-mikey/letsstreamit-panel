ALTER TABLE "stations" ADD COLUMN IF NOT EXISTS "kind" text NOT NULL DEFAULT 'audio';
ALTER TABLE "stations" ADD COLUMN IF NOT EXISTS "stream_key" text;
