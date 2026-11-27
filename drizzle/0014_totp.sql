-- Optional TOTP two-factor authentication (RFC 6238).
--
-- The second factor lives on the user row: an account either has a confirmed
-- secret or it does not. `totp_enabled` only flips to true once a code has been
-- confirmed, so an abandoned setup can never lock anyone out.
--
-- `totp_last_step` is the counter of the last accepted code. A TOTP code is
-- valid for its whole 30-second window, so without this a code observed by
-- someone else (shoulder-surf, a proxy log) could be replayed inside that
-- window; storing the step makes each code single-use.
--
-- `totp_recovery_codes` holds a JSON array of SHA-256 hashes of single-use
-- recovery codes — never the codes themselves.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "totp_secret" text;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "totp_enabled" boolean NOT NULL DEFAULT false;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "totp_confirmed_at" timestamptz;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "totp_last_step" bigint;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "totp_recovery_codes" text;
