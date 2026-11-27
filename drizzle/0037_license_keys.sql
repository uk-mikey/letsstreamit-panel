-- Licence keys (src/lib/license.ts, src/lib/license-shared.ts).
--
-- The panel is sold "free, with a licence key": an operator is given a key, the
-- host who runs the install issues keys to their own customers from
-- **Admin → Licence**, and until an account has activated one it cannot use the
-- panel at all (every /dashboard page redirects, every station operation is
-- refused). Two tables, because "what was issued" and "who redeemed it" are two
-- different questions and the second must survive revoking the first.
--
-- license_keys: one row per key handed out.
--
--   * `key_hash` is a SHA-256 of the canonical key and is the only form stored:
--     the plaintext exists once, in the response that created it, exactly like
--     an API key (src/lib/apikeys.ts). `key_prefix` keeps the first group so the
--     admin list can name a key without revealing it.
--   * `label`/`plan` are free text for the host's own records ("Kiosk FM",
--     "growth"), never checked against anything — this panel is not a billing
--     system and must not pretend to be one.
--   * `seats`/`activations` are the redemption budget. The default of one is
--     what makes the common case honest: a key given to one customer, and a
--     second account trying to redeem it is told the key is already in use
--     rather than silently sharing it.
--   * `expires_at` is optional (NULL = never) and is read at redemption and on
--     every gate check, so an expired key locks the account it had activated.
--     `revoked_at` is the host's kill switch and works the same way.
--
-- license_activations: who redeemed what, and when they stopped.
--
--   * A released row is kept (`released_at`) rather than deleted: "this account
--     was licensed from March to June, then the key was revoked" is the whole
--     audit trail, and a host reading a support ticket needs it.
--   * The partial unique index is the one-per-account rule expressed where it
--     cannot be bypassed: two concurrent activations cannot both be live.
CREATE TABLE IF NOT EXISTS license_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key_hash text NOT NULL UNIQUE,
  key_prefix text NOT NULL,
  label text NOT NULL DEFAULT '',
  plan text NOT NULL DEFAULT '',
  seats integer NOT NULL DEFAULT 1,
  activations integer NOT NULL DEFAULT 0,
  expires_at timestamptz,
  revoked_at timestamptz,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS license_activations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key_id uuid NOT NULL REFERENCES license_keys(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  activated_from text NOT NULL DEFAULT '',
  activated_at timestamptz NOT NULL DEFAULT now(),
  released_at timestamptz,
  released_reason text NOT NULL DEFAULT ''
);

CREATE UNIQUE INDEX IF NOT EXISTS license_activations_live_user_idx
  ON license_activations (user_id) WHERE released_at IS NULL;

CREATE INDEX IF NOT EXISTS license_activations_key_idx
  ON license_activations (key_id);

-- The admin list and the "has anything ever been issued" question both read the
-- keys newest-first.
CREATE INDEX IF NOT EXISTS license_keys_created_idx
  ON license_keys (created_at);
