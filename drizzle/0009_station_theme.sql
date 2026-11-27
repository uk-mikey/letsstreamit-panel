-- Per-station public page theme (see src/lib/themes.ts).
-- NULL/empty = the station default (classic dark look with the station's
-- accent); otherwise a serialised ThemeConfig ({i,a,r}) chosen on the
-- Landing page & branding tab.
ALTER TABLE stations ADD COLUMN IF NOT EXISTS theme text;
