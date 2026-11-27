-- Social sign-in (src/lib/oauth-providers.ts, src/lib/oauth-store.ts).
--
-- oauth_accounts links a provider identity to a local account. The
-- (provider, provider_user_id) pair is unique, so one provider account can
-- only ever point at one user; email is recorded for the operator's benefit
-- and is never used to resolve who is signing in.
--
-- oauth_states holds an authorization that is in flight: the hash of the state
-- the cookie carries, plus the PKCE verifier and the OIDC nonce. Kept
-- server-side so a forged cookie cannot smuggle in its own verifier, and
-- single-use — the row is deleted when the callback arrives.
CREATE TABLE IF NOT EXISTS oauth_accounts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 provider text NOT NULL,
 provider_user_id text NOT NULL,
 email text NOT NULL DEFAULT '',
 created_at timestamptz NOT NULL DEFAULT now(),
 last_login_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS oauth_accounts_provider_uq ON oauth_accounts(provider, provider_user_id);
CREATE INDEX IF NOT EXISTS oauth_accounts_user_idx ON oauth_accounts(user_id);
CREATE TABLE IF NOT EXISTS oauth_states (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 state_hash text NOT NULL UNIQUE,
 provider text NOT NULL,
 code_verifier text NOT NULL,
 nonce text NOT NULL DEFAULT '',
 next_path text NOT NULL DEFAULT '/dashboard',
 expires_at timestamptz NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS oauth_states_expires_idx ON oauth_states(expires_at);
