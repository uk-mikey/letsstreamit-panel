-- DJ chat bots (src/lib/chat-bot.ts): one row per station and platform.
--
-- Tokens and secrets live here because they are per station and per platform;
-- the owner API never returns them in full. `last_status` is the station status
-- the bot last saw, so the go-live announcement fires once on the transition
-- into 'running' and not on every scheduler tick.
CREATE TABLE IF NOT EXISTS "station_chat_bots" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "station_id" uuid NOT NULL REFERENCES "stations"("id") ON DELETE CASCADE,
  "platform" text NOT NULL CHECK ("platform" IN ('telegram', 'discord')),
  "enabled" boolean NOT NULL DEFAULT true,
  "telegram_bot_token" text NOT NULL DEFAULT '',
  "telegram_chat_id" text NOT NULL DEFAULT '',
  "telegram_secret" text NOT NULL DEFAULT '',
  "discord_application_id" text NOT NULL DEFAULT '',
  "discord_public_key" text NOT NULL DEFAULT '',
  "discord_bot_token" text NOT NULL DEFAULT '',
  "discord_webhook_url" text NOT NULL DEFAULT '',
  "last_status" text NOT NULL DEFAULT '',
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "station_chat_bots_station_platform_uq"
  ON "station_chat_bots" ("station_id", "platform");
