-- 0017_station_sites.sql
-- The editable DJ website (src/lib/site.ts).
--
-- Every station already has a public *landing page* at /s/<slug> — a fixed
-- layout built from the station's own branding (tagline, accent, theme, socials).
-- That page is generated, not authored: the owner picks a look, never words.
--
-- This adds the authored half: a small multi-page site the owner writes, served
-- at /s/<slug>/site (and /s/<slug>/site/<page>). Two tables rather than one JSON
-- blob in `settings` (the shape the admin landing editor uses) because:
--   * a custom page is a URL, so its slug has to be unique per station and
--     resolvable on its own — a constraint a JSON array can only enforce by
--     loading every document and scanning it;
--   * page order is data the reader sorts on, which is what `position` is for;
--   * `enabled` is a publish switch the public route can filter on in one
--     indexed lookup instead of parsing a blob per request.
--
-- `links` *is* JSON text: it is a free-form list of {label,url} rows shown on the
-- hero, never queried by value, and only ever read as a whole. It is validated
-- on write (parseLinks) and never trusted on read.
--
-- Both tables cascade with the station: a DJ website has no meaning without the
-- station it belongs to. `updated_by` is SET NULL so deleting a crew member's
-- account does not erase the fact that a save happened.
--
-- ON CONFLICT (station_id) makes the save an upsert — one row per station, no
-- read-then-write race between two open editor tabs.

CREATE TABLE IF NOT EXISTS station_sites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  station_id uuid NOT NULL UNIQUE REFERENCES stations(id) ON DELETE CASCADE,
  -- Published? Drafts are saved and editable but the public route 404s.
  enabled boolean NOT NULL DEFAULT false,
  -- Hero. Blank falls back to the station name / tagline at render time, so an
  -- owner can publish immediately and fill the copy in later.
  headline text NOT NULL DEFAULT '',
  intro text NOT NULL DEFAULT '',
  -- Long-form bio; blank-line separated paragraphs (see `paragraphs`).
  about text NOT NULL DEFAULT '',
  -- Comma-separated styles, rendered as chips (see `parseGenres`).
  genres text NOT NULL DEFAULT '',
  contact_email text NOT NULL DEFAULT '',
  booking_note text NOT NULL DEFAULT '',
  -- JSON array of {label,url}; validated by parseLinks on every write.
  links text NOT NULL DEFAULT '[]',
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL
);

-- The "which stations have a published site" lookup the public landing page
-- makes to decide whether to link out to the DJ website.
CREATE INDEX IF NOT EXISTS station_sites_updated_idx ON station_sites (updated_at);

CREATE TABLE IF NOT EXISTS station_site_pages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  station_id uuid NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
  -- URL segment: /s/<station-slug>/site/<slug>.
  slug text NOT NULL,
  title text NOT NULL,
  body text NOT NULL DEFAULT '',
  position integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- One page per slug per station — also the conflict target the save path's
-- page upsert relies on.
CREATE UNIQUE INDEX IF NOT EXISTS station_site_pages_slug_uq
  ON station_site_pages (station_id, slug);

-- Reading a site's pages in authored order.
CREATE INDEX IF NOT EXISTS station_site_pages_order_idx
  ON station_site_pages (station_id, position);
