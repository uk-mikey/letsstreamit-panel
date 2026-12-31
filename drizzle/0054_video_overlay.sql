-- Now-playing lower third for live-video stations.
--
-- One row per station, created only when an owner saves the overlay card.
-- `enabled` is false by default: the overlay makes the panel re-encode the
-- picture, which costs CPU, so no station gets it without an explicit choice.
-- Positions and styles are validated again in code; the CHECK constraints keep
-- a hand-edited row from holding a value the drawtext filter cannot use.
CREATE TABLE IF NOT EXISTS "stream_overlays" (
  "station_id" uuid PRIMARY KEY REFERENCES "stations"("id") ON DELETE CASCADE,
  "enabled" boolean NOT NULL DEFAULT false,
  "position" text NOT NULL DEFAULT 'bottom-left'
    CHECK ("position" IN ('bottom-left', 'bottom-center', 'bottom-right')),
  "style" text NOT NULL DEFAULT 'dark'
    CHECK ("style" IN ('dark', 'light')),
  "show_artist" boolean NOT NULL DEFAULT true,
  "updated_at" timestamptz NOT NULL DEFAULT now()
);
