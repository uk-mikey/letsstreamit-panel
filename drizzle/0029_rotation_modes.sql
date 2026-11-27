-- Rotation rule kinds and their "do not select from … until …" window.
--
-- A rule used to be a weight and a daypart only. It now also carries:
--   mode                — weighted | randomized | sequential | shuffled
--   exclude_start_minute / exclude_end_minute
--                       — an optional window *inside* the daypart the rule must
--                         not select from (NULL = no exclusion). Minutes from
--                         local midnight; the window may wrap past midnight.
--
-- Added with `IF NOT EXISTS` and a default so an existing install keeps its
-- behaviour: every rule already in the table becomes a `weighted` rule with no
-- exclusion window, which is exactly what it was.
ALTER TABLE rotation_rules ADD COLUMN IF NOT EXISTS mode text NOT NULL DEFAULT 'weighted';
ALTER TABLE rotation_rules ADD COLUMN IF NOT EXISTS exclude_start_minute integer;
ALTER TABLE rotation_rules ADD COLUMN IF NOT EXISTS exclude_end_minute integer;
