-- 0019_site_downloads.sql
-- Two things for the DJ website's live sections (src/lib/site-shared.ts,
-- src/lib/downloads.ts):
--
--   1. `show_chat` / `show_downloads` on station_sites — the switches for the
--      live chat box and the listener mix downloads. DEFAULT true for the same
--      reason as the schedule/episode switches in 0018: a site saved before the
--      section existed gains it, and the editor always sends both, so a save
--      cannot silently drop a preference.
--
--   2. `station_downloads` — mixes uploaded by *listeners*. The owner moderates
--      by hiding rather than deleting, which is why `status` is a column instead
--      of a delete: an un-hidden row comes back, and a hidden row still tells the
--      owner who uploaded it.
--
-- `user_id` is ON DELETE SET NULL and `uploader_name` is copied at upload time:
-- a mix stays attributable after the account that sent it is gone.
--
-- Files live in <station>/downloads and are streamed back only through
-- /api/stations/<id>/downloads/<id>/file, which filters on `status` — nothing
-- under the data directory is served directly.

ALTER TABLE station_sites
  ADD COLUMN IF NOT EXISTS show_chat boolean NOT NULL DEFAULT true;

ALTER TABLE station_sites
  ADD COLUMN IF NOT EXISTS show_downloads boolean NOT NULL DEFAULT true;

CREATE TABLE IF NOT EXISTS station_downloads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  station_id uuid NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  uploader_name text NOT NULL DEFAULT '',
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  file_path text NOT NULL,
  file_name text NOT NULL,
  size_bytes integer NOT NULL DEFAULT 0,
  duration_secs integer,
  status text NOT NULL DEFAULT 'visible', -- 'visible' | 'hidden'
  downloads integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- The public list ("visible, newest first") and the owner's moderation list.
CREATE INDEX IF NOT EXISTS station_downloads_station_idx
  ON station_downloads (station_id, status, created_at);

-- The per-uploader cap that stops one account filling the section.
CREATE INDEX IF NOT EXISTS station_downloads_user_idx
  ON station_downloads (user_id);
