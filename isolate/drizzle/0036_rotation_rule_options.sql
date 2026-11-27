-- Two more things a rotation rule can say about itself.
--
-- `always_on` — the rule has no daypart at all: it is in force every minute and
-- the start/end columns are ignored (they are kept so turning the daypart back
-- on does not mean re-entering the times). This is the "Playlist, Pick, Weight,
-- no timing" rule the rotation form offers.
--
-- `queue_whole` — queue this rule's entire playlist rather than the rolling
-- 20-track window the AutoDJ otherwise keeps ahead of itself, so a 200-track
-- playlist plays through before anything in it comes round again.
--
-- Both default to false, which is exactly how every existing rule behaved, so
-- an install that never touches the new controls is unchanged.
ALTER TABLE rotation_rules ADD COLUMN IF NOT EXISTS always_on boolean NOT NULL DEFAULT false;
ALTER TABLE rotation_rules ADD COLUMN IF NOT EXISTS queue_whole boolean NOT NULL DEFAULT false;
