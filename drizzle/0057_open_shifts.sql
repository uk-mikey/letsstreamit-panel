-- Open shift board: a weekly show slot with no presenter can be offered to the
-- station's accepted crew, who claim it from the Schedule tab.
--
-- `user_id` on `shows` is already nullable (it becomes NULL when the presenter's
-- account is deleted), so an unassigned slot needs no new column for the
-- presenter. `open_to_crew` is the owner's explicit "anyone in the crew may take
-- this" flag: a slot whose presenter was merely deleted is NOT advertised to the
-- crew until the owner opens it. `claimed_at` records when a crew member took an
-- open slot, so the board can say it was claimed rather than assigned by the
-- owner. Both default to "not open", so existing schedules do not change.
ALTER TABLE shows ADD COLUMN IF NOT EXISTS open_to_crew boolean NOT NULL DEFAULT false;
ALTER TABLE shows ADD COLUMN IF NOT EXISTS claimed_at timestamptz;
