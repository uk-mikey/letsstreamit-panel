/**
 * Social sign-in: the network half of the handshake — exchanging the code for
 * tokens, and turning those tokens into one identity record.
 *
 * Deliberately separate from oauth-store.ts (which owns the database) and
 * oauth-providers.ts (which owns the pure rules), so the parts that talk to
 * Google/Microsoft/Facebook/Apple are in one place with all of their
 * provider-specific quirks.
 *
 * Everything here fails closed: a provider that answers with something
 * unexpected yields null and the caller sends the user back to sign-in, rather
 * than signing them in as whoever the payload happened to name.
 */

import {
  PROVIDERS,
  normalizeProfile,
  providerCredentials,
  verifyIdToken,
  type Env,
  type Jwk,
  type OauthProfile,
  type ProviderId,
} from "./oauth-providers";

export type TokenSet = { accessToken: string; idToken: string };

const NETWORK_TIMEOUT_MS = 10_000;

/**
 * Trade the authorization code for tokens.
 *
 * All four providers accept the same form-encoded authorization_code request,
 * so there is one shape here (Apple and Facebook included) — the differences
 * that matter are in the profile step below.
 */
export async function exchangeCode(
  id: ProviderId,
  input: { code: string; redirectUri: string; codeVerifier: string },
  env: Env = process.env
): Promise<TokenSet | null> {
  const credentials = providerCredentials(id, env);
  if (!credentials) return null;

  const form = new URLSearchParams({
    grant_type: "authorization_code",
    code: input.code,
    redirect_uri: input.redirectUri,
    client_id: credentials.clientId,
    client_secret: credentials.clientSecret,
    code_verifier: input.codeVerifier,
  });

  try {
    const res = await fetch(PROVIDERS[id].tokenUrl(env), {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: form.toString(),
      signal: AbortSignal.timeout(NETWORK_TIMEOUT_MS),
      cache: "no-store",
    });

    if (!res.ok) {
      // The body can name the real problem (a redirect_uri mismatch, a bad
      // secret). Logged for the operator, never shown to the visitor.
      console.error(`[oauth] ${id} token exchange failed: ${res.status} ${(await res.text()).slice(0, 300)}`);
      return null;
    }

    const data = (await res.json()) as {
      access_token?: string;
      id_token?: string;
      error?: string;
      error_description?: string;
    };
    if (data.error) {
      console.error(`[oauth] ${id} token exchange error: ${data.error} ${data.error_description ?? ""}`);
      return null;
    }
    return { accessToken: data.access_token || "", idToken: data.id_token || "" };
  } catch (err) {
    console.error(`[oauth] ${id} token exchange unreachable:`, (err as Error).message);
    return null;
  }
}

/**
 * The provider's view of who just signed in.
 *
 * Apple is the odd one: it has no userinfo endpoint at all, so the id_token is
 * the assertion — and an assertion is only worth something if it is verified,
 * so the signature is checked against Apple's published keys (with a refetch
 * on an unknown key id, which is how a key rotation looks from here).
 */
export async function fetchIdentity(
  id: ProviderId,
  tokens: TokenSet,
  nonce: string,
  env: Env = process.env
): Promise<OauthProfile | null> {
  const config = PROVIDERS[id];
  const credentials = providerCredentials(id, env);
  if (!credentials) return null;

  if (config.identity.kind === "id_token") {
    if (!tokens.idToken) return null;
    const payload = await verifyAppleIdToken(tokens.idToken, credentials.clientId, nonce);
    return payload ? normalizeProfile(id, payload) : null;
  }

  if (!tokens.accessToken) return null;
  try {
    const res = await fetch(config.identity.url, {
      headers: {
        Authorization: `Bearer ${tokens.accessToken}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(NETWORK_TIMEOUT_MS),
      cache: "no-store",
    });
    if (!res.ok) {
      console.error(`[oauth] ${id} userinfo failed: ${res.status}`);
      return null;
    }
    const raw = (await res.json()) as Record<string, unknown>;
    return normalizeProfile(id, raw);
  } catch (err) {
    console.error(`[oauth] ${id} userinfo unreachable:`, (err as Error).message);
    return null;
  }
}

const APPLE_JWKS_URL = "https://appleid.apple.com/auth/keys";
const APPLE_JWKS_TTL_MS = 60 * 60 * 1000;

let appleKeys: { fetchedAt: number; keys: Jwk[] } | null = null;

async function appleJwks(force = false): Promise<Jwk[]> {
  if (!force && appleKeys && Date.now() - appleKeys.fetchedAt < APPLE_JWKS_TTL_MS) {
    return appleKeys.keys;
  }
  try {
    const res = await fetch(APPLE_JWKS_URL, {
      signal: AbortSignal.timeout(NETWORK_TIMEOUT_MS),
      cache: "no-store",
    });
    if (!res.ok) {
      console.error(`[oauth] apple JWKS fetch failed: ${res.status}`);
      return appleKeys?.keys ?? [];
    }
    const data = (await res.json()) as { keys?: Jwk[] };
    const keys = Array.isArray(data.keys) ? data.keys : [];
    if (keys.length > 0) appleKeys = { fetchedAt: Date.now(), keys };
    return keys;
  } catch (err) {
    console.error("[oauth] apple JWKS unreachable:", (err as Error).message);
    return appleKeys?.keys ?? [];
  }
}

export async function verifyAppleIdToken(
  idToken: string,
  clientId: string,
  nonce: string
): Promise<Record<string, unknown> | null> {
  const checks = { issuer: "https://appleid.apple.com", audience: clientId, nonce };
  let keys = await appleJwks();
  let payload = verifyIdToken(idToken, keys, checks);

  // A key id we do not know about is a rotation, not a forged token: refresh
  // once before giving up.
  if (!payload && keys.length > 0) {
    keys = await appleJwks(true);
    payload = verifyIdToken(idToken, keys, checks);
  }
  if (!payload) {
    console.error("[oauth] apple id_token could not be verified");
    return null;
  }
  return payload;
}
