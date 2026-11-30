-- The streaming server an administrator assigned to an account.
--
-- Empty is a real value: the account chooses any installed engine in the New
-- station form, as before. A set value pins every *new* radio station that
-- account creates to that engine; stations that already exist keep the server
-- they were built on, because moving one would mean a new config, port and
-- source password rather than a column update.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "streaming_engine" text NOT NULL DEFAULT '';
