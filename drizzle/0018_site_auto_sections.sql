-- 0018_site_auto_sections.sql
-- The DJ website's automatic sections (src/lib/site-shared.ts): the station's
-- own upcoming shows and its latest episodes, pulled from `shows` and
-- `recordings` rather than typed into the site.
--
-- They are switches rather than content: nothing is copied, so a show moved in
-- the dashboard schedule or a recording that finishes after the last save shows
-- up on the public site immediately — that is the whole point of the section.
--
-- DEFAULT true is deliberate. A site saved before these switches existed has no
-- stored preference, and the useful default for "show my schedule" is yes; an
-- owner who does not want a section turns it off in the editor, and the editor
-- always sends both fields, so a save cannot silently drop the preference.
--
-- ADD COLUMN IF NOT EXISTS keeps this re-runnable; 42701 (duplicate_column) is
-- tolerated by src/lib/migrate.ts for databases that already ran it.

ALTER TABLE station_sites
  ADD COLUMN IF NOT EXISTS show_schedule boolean NOT NULL DEFAULT true;

ALTER TABLE station_sites
  ADD COLUMN IF NOT EXISTS show_episodes boolean NOT NULL DEFAULT true;
