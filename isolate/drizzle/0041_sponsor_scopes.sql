-- Sponsor links can be scoped to the spots they report on (src/lib/sponsor-portal.ts).
--
-- 0040 creates the table with this column for a fresh install. This file exists
-- because migrations run once and are tracked by filename: an install that
-- applied an earlier copy of 0040 (during development, or from a build that
-- predates the column) would otherwise read a `spot_ids` that is not there, and
-- every sponsor report would fail instead of showing every spot.
ALTER TABLE sponsor_links ADD COLUMN IF NOT EXISTS spot_ids text NOT NULL DEFAULT '';
