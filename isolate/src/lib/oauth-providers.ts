/**
 * Social sign-in: the provider registry and the pure rules behind the
 * OAuth 2.0 / OpenID Connect authorization-code handshake.
 *
 * Everything here is a function of its arguments — no database, no cookies, no
 * Next runtime — so the tricky parts (PKCE derivation, the authorize URL,
 * Apple's signed client secret, id_token verification, turning four different
 * profile shapes into one) are exercised directly in scripts/verify-oauth.ts
 * instead of being trusted.
 *
 * The flow, and which module owns each step:
 *
 *   1. `/api/auth/oauth/<provider>` builds the authorize URL (here) and stores
 *      state + PKCE verifier + nonce in `oauth_states` (oauth-store.ts).
 *   2. the provider redirects back to
 *      `/api/auth/oauth/<provider>/callback`, which exchanges the code and
 *      reads the identity (here).
 *   3. oauth-store.ts resolves that identity to a local account; the route
 *      creates the session — the same `sessions` row and cookie as a password
 *      sign-in, so nothing downstream can tell the two apart.
 *
 * Providers are opt-in exactly like Turnstile: with no credentials in the
 * environment no button is rendered and no route does anything.
 */

import {
  createHash,
  createPublicKey,
  createSign,
  createVerify,
  randomBytes,
  type JsonWebKey,
} from "node:crypto";

export type ProviderId = "google" | "microsoft" | "facebook" | "apple";

/** Read-only view of the environment so every function stays testable. */
export type Env = Record<string, string | undefined>;

/** Cookie holding the single-use `state` for the in-flight authorization. */
export const OAUTH_STATE_COOKIE = "lss_oauth";
/** Minutes an authorization attempt may sit unfinished. */
export const OAUTH_STATE_MINUTES = 10;

export type ProviderConfig = {
  id: ProviderId;
  /** Shown on the button: "Continue with <label>". */
  label: string;
  authorizeUrl: (env: Env) => string;
  tokenUrl: (env: Env) => string;
  /**
   * Where the identity comes from after the code is exchanged: a userinfo
   * endpoint (Bearer access token) or the id_token itself (Apple sends no
   * userinfo endpoint — the JWT is the assertion).
   */
  identity: { kind: "userinfo"; url: string } | { kind: "id_token" };
  scopes: string[];
  /** Extra parameters on every authorize request. */
  authorizeParams: Record<string, string>;
  /** A `nonce` is only meaningful for the OIDC providers. */
  nonce: boolean;
  /** Apple posts the authorization response back as a form, not a query. */
  formPost: boolean;
  clientIdEnv: string;
  clientSecretEnv: string;
};

/**
 * Three of the four are plain OIDC/Graph endpoints. Microsoft's URLs carry the
 * tenant (`common` unless MICROSOFT_TENANT narrows it to one directory).
 */
export const PROVIDERS: Record<ProviderId, ProviderConfig> = {
  google: {
    id: "google",
    label: "Google",
    authorizeUrl: () => "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: () => "https://oauth2.googleapis.com/token",
    identity: { kind: "userinfo", url: "https://openidconnect.googleapis.com/v1/userinfo" },
    scopes: ["openid", "email", "profile"],
    // `select_account` so a shared machine does not silently reuse the last
    // Google session, which is how people sign into the wrong station.
    authorizeParams: { prompt: "select_account" },
    nonce: true,
    formPost: false,
    clientIdEnv: "GOOGLE_CLIENT_ID",
    clientSecretEnv: "GOOGLE_CLIENT_SECRET",
  },
  microsoft: {
    id: "microsoft",
    label: "Microsoft",
    authorizeUrl: (env) => `https://login.microsoftonline.com/${microsoftTenant(env)}/oauth2/v2.0/authorize`,
    tokenUrl: (env) => `https://login.microsoftonline.com/${microsoftTenant(env)}/oauth2/v2.0/token`,
    identity: { kind: "userinfo", url: "https://graph.microsoft.com/oidc/userinfo" },
    scopes: ["openid", "email", "profile", "User.Read"],
    authorizeParams: {},
    nonce: true,
    formPost: false,
    clientIdEnv: "MICROSOFT_CLIENT_ID",
    clientSecretEnv: "MICROSOFT_CLIENT_SECRET",
  },
  facebook: {
    id: "facebook",
    label: "Facebook",
    authorizeUrl: () => "https://www.facebook.com/v21.0/dialog/oauth",
    tokenUrl: () => "https://graph.facebook.com/v21.0/oauth/access_token",
    identity: { kind: "userinfo", url: "https://graph.facebook.com/v21.0/me?fields=id,name,email" },
    scopes: ["public_profile", "email"],
    authorizeParams: {},
    // Facebook is plain OAuth 2.0, not OIDC: there is no id_token and so no
    // nonce to bind. PKCE is still sent (Facebook supports it).
    nonce: false,
    formPost: false,
    clientIdEnv: "FACEBOOK_CLIENT_ID",
    clientSecretEnv: "FACEBOOK_CLIENT_SECRET",
  },
  apple: {
    id: "apple",
    label: "Apple",
    authorizeUrl: () => "https://appleid.apple.com/auth/authorize",
    tokenUrl: () => "https://appleid.apple.com/auth/token",
    identity: { kind: "id_token" },
    scopes: ["name", "email"],
    // Apple only returns name/email on the very first authorization, and only
    // when it is asked to post the response back as a form.
    authorizeParams: { response_mode: "form_post" },
    nonce: true,
    formPost: true,
    clientIdEnv: "APPLE_CLIENT_ID",
    clientSecretEnv: "APPLE_CLIENT_SECRET",
  },
};

/** The order buttons appear in — broadest reach first. */
export const PROVIDER_ORDER: ProviderId[] = ["google", "microsoft", "facebook", "apple"];

export function isProviderId(value: string): value is ProviderId {
  return Object.prototype.hasOwnProperty.call(PROVIDERS, value);
}

function microsoftTenant(env: Env): string {
  const tenant = (env.MICROSOFT_TENANT || "").trim();
  // `common` (the default) serves work/school AND personal accounts; a
  // directory id or a verified domain restricts sign-in to one tenant.
  return /^[A-Za-z0-9.\-_]+$/.test(tenant) ? tenant : "common";
}

/* --------------------------------------------------------------------------- *
 * Credentials
 * ------------------------------------------------------------------------ */

export type ProviderCredentials = { clientId: string; clientSecret: string };

/** Minutes an Apple client secret stays valid (Apple's own ceiling is 6 months). */
export const APPLE_SECRET_MINUTES = 30;

/**
 * Apple does not issue a static client secret: you sign a short-lived ES256 JWT
 * with a `.p8` key from the developer portal. `APPLE_CLIENT_SECRET` is accepted
 * as an escape hatch for operators who would rather paste a pre-generated one.
 */
export function appleClientSecret(env: Env = process.env, now = Date.now()): string | null {
  const staticSecret = (env.APPLE_CLIENT_SECRET || "").trim();
  if (staticSecret) return staticSecret;

  const clientId = (env.APPLE_CLIENT_ID || "").trim();
  const teamId = (env.APPLE_TEAM_ID || "").trim();
  const keyId = (env.APPLE_KEY_ID || "").trim();
  // A PEM pasted into a single-line env var usually arrives with literal \n.
  const privateKey = (env.APPLE_PRIVATE_KEY || "").replace(/\\n/g, "\n").trim();
  if (!clientId || !teamId || !keyId || !privateKey) return null;

  const issuedAt = Math.floor(now / 1000);
  try {
    return signEs256(
      { alg: "ES256", kid: keyId, typ: "JWT" },
      {
        iss: teamId,
        iat: issuedAt,
        exp: issuedAt + APPLE_SECRET_MINUTES * 60,
        aud: "https://appleid.apple.com",
        sub: clientId,
      },
      privateKey
    );
  } catch (err) {
    console.error("[oauth] APPLE_PRIVATE_KEY could not sign a client secret:", (err as Error).message);
    return null;
  }
}

/**
 * Sign a compact JWT with ES256. `ieee-p1363` is what makes Node emit the raw
 * r||s signature JOSE requires instead of ASN.1 DER.
 */
export function signEs256(header: object, payload: object, privateKeyPem: string): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const signingInput = `${part(header)}.${part(payload)}`;
  const signature = createSign("sha256")
    .update(signingInput)
    .sign({ key: privateKeyPem, dsaEncoding: "ieee-p1363" });
  return `${signingInput}.${signature.toString("base64url")}`;
}

/**
 * A provider is offered only when it is fully configured. A half-configured
 * provider (an id with no secret) renders no button at all rather than a button
 * that fails at the redirect.
 */
export function providerCredentials(id: ProviderId, env: Env = process.env): ProviderCredentials | null {
  const config = PROVIDERS[id];
  const clientId = (env[config.clientIdEnv] || "").trim();
  if (!clientId) return null;
  const clientSecret =
    id === "apple" ? appleClientSecret(env) : (env[config.clientSecretEnv] || "").trim();
  if (!clientSecret) return null;
  return { clientId, clientSecret };
}

export function enabledProviders(env: Env = process.env): ProviderId[] {
  return PROVIDER_ORDER.filter((id) => providerCredentials(id, env) !== null);
}

/** What a sign-in page needs to draw the buttons: the id and its label. */
export type ProviderOption = { id: ProviderId; label: string };

export function enabledProviderOptions(env: Env = process.env): ProviderOption[] {
  return enabledProviders(env).map((id) => ({ id, label: PROVIDERS[id].label }));
}

/* --------------------------------------------------------------------------- *
 * PKCE, state and the authorize URL
 * ------------------------------------------------------------------------ */

export type Pkce = { verifier: string; challenge: string };

export function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

/**
 * A fresh PKCE pair. The verifier is 32 random bytes base64url-encoded — 43
 * characters, inside RFC 7636's 43..128, and always URL-safe.
 */
export function pkcePair(): Pkce {
  const verifier = randomToken(32);
  return { verifier, challenge: pkceChallenge(verifier) };
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

/** What `oauth_states.state_hash` stores, so a database leak holds no live state. */
export function stateHash(state: string): string {
  return createHash("sha256").update(state).digest("hex");
}

/** Constant-time-ish comparison for the state check. */
export function sameState(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export type AuthorizeInput = {
  redirectUri: string;
  state: string;
  codeChallenge: string;
  nonce: string;
  /** Pre-selects the account, when the caller knows the address. */
  loginHint?: string;
};

export function buildAuthorizeUrl(
  id: ProviderId,
  input: AuthorizeInput,
  env: Env = process.env
): string {
  const config = PROVIDERS[id];
  const credentials = providerCredentials(id, env);
  if (!credentials) throw new Error(`${id} is not configured`);

  const url = new URL(config.authorizeUrl(env));
  url.searchParams.set("client_id", credentials.clientId);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", config.scopes.join(" "));
  url.searchParams.set("state", input.state);
  url.searchParams.set("code_challenge", input.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  if (config.nonce) url.searchParams.set("nonce", input.nonce);
  if (input.loginHint) url.searchParams.set("login_hint", input.loginHint);
  for (const [key, value] of Object.entries(config.authorizeParams)) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}

/** The absolute callback the provider redirects to. Must match its console. */
export function redirectUri(baseUrl: string, id: ProviderId): string {
  return `${baseUrl.replace(/\/+$/, "")}/api/auth/oauth/${id}/callback`;
}

/**
 * The panel's own origin, as the browser sees it.
 *
 * `APP_URL` wins when set (the same escape hatch the mailer uses), because the
 * redirect_uri has to be registered with each provider verbatim and a reverse
 * proxy may not forward the original scheme. Otherwise it is derived from the
 * forwarded headers; a plain http install must not get an https redirect_uri
 * the provider will reject.
 */
export function baseUrlFrom(input: {
  appUrl?: string | null;
  proto?: string | null;
  host?: string | null;
}): string {
  const configured = (input.appUrl || "").trim();
  if (configured) return configured.replace(/\/+$/, "");

  const host = (input.host || "").split(",")[0].trim();
  if (!host) return "";
  const proto = ((input.proto || "").split(",")[0].trim() || "http").toLowerCase();
  return `${proto === "https" ? "https" : "http"}://${host}`;
}

/**
 * Where to land after a successful sign-in. Only a same-site path is ever
 * honoured: an absolute or protocol-relative value would turn the OAuth
 * callback into an open redirect, and browsers treat a leading `\` as `/`.
 */
export function safeNextPath(raw: string | null | undefined, fallback = "/dashboard"): string {
  const value = (raw || "").trim();
  if (!value.startsWith("/")) return fallback;
  if (value.startsWith("//") || value.startsWith("/\\")) return fallback;
  if (value.includes("\\")) return fallback;
  return value;
}

/* --------------------------------------------------------------------------- *
 * Identity
 * ------------------------------------------------------------------------ */

export type OauthProfile = {
  /** The provider's stable id for this account (`sub` / `id`). */
  providerUserId: string;
  /** Lower-cased address, or "" when the provider shared none. */
  email: string;
  /**
   * Whether the PROVIDER vouches for the address. Only a verified address may
   * be auto-linked to an existing local account — an unverified one is an
   * account-takeover route.
   */
  emailVerified: boolean;
  name: string;
};

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function flag(value: unknown): boolean {
  return value === true || value === "true" || value === 1 || value === "1";
}

/**
 * Turn a provider's own profile shape into one record. Returns null when there
 * is no stable subject id — without it there is nothing to link on next time.
 */
export function normalizeProfile(id: ProviderId, raw: Record<string, unknown> | null): OauthProfile | null {
  if (!raw || typeof raw !== "object") return null;

  const email = text(raw.email).toLowerCase();
  const name = text(raw.name) || text(raw.display_name) || text(raw.given_name);

  switch (id) {
    case "google": {
      const sub = text(raw.sub);
      if (!sub) return null;
      return { providerUserId: sub, email, emailVerified: flag(raw.email_verified), name };
    }
    case "microsoft": {
      const sub = text(raw.sub) || text(raw.oid) || text(raw.id);
      if (!sub) return null;
      // Graph's userinfo has no email_verified flag: the address comes from the
      // directory the account lives in, so it is treated as owned by it.
      const address = email || text(raw.preferred_username).toLowerCase();
      return { providerUserId: sub, email: address, emailVerified: address !== "", name };
    }
    case "facebook": {
      const sub = text(raw.id);
      if (!sub) return null;
      // Facebook does not verify addresses, so a match against a local account
      // is never enough on its own to hand that account over.
      return { providerUserId: sub, email, emailVerified: false, name };
    }
    case "apple": {
      const sub = text(raw.sub);
      if (!sub) return null;
      return { providerUserId: sub, email, emailVerified: flag(raw.email_verified), name };
    }
    default:
      return null;
  }
}

/* --------------------------------------------------------------------------- *
 * The linking policy
 * ------------------------------------------------------------------------ */

export type LinkDecision =
  | { action: "use-linked" }
  | { action: "link-existing" }
  | { action: "create" }
  | { action: "refuse"; code: "no_email" | "email_taken" | "suspended" };

/**
 * Whether a provider identity may sign in, and as whom.
 *
 * The single most dangerous decision in this feature, so it is one readable
 * table rather than conditionals threaded through a database function — and it
 * is checked in scripts/verify-oauth.ts.
 *
 * The rule that matters: a provider id that has signed in before identifies its
 * account outright, but an ADDRESS may only adopt an existing account when the
 * provider vouches for it. Without that second half, whoever can register
 * `you@example.com` at a lax provider inherits your account.
 */
export function decideOauthLink(input: {
  /** The account this provider id is already linked to, if any. */
  linked: { suspended: boolean } | null;
  /** The address the provider reported (lower-cased); "" when it shared none. */
  email: string;
  /** Whether the provider vouches for that address. */
  emailVerified: boolean;
  /** The local account already using that address, if any. */
  existing: { suspended: boolean } | null;
}): LinkDecision {
  if (input.linked) {
    if (input.linked.suspended) return { action: "refuse", code: "suspended" };
    return { action: "use-linked" };
  }
  if (!input.email) return { action: "refuse", code: "no_email" };
  if (input.existing) {
    if (input.existing.suspended) return { action: "refuse", code: "suspended" };
    if (!input.emailVerified) return { action: "refuse", code: "email_taken" };
    return { action: "link-existing" };
  }
  return { action: "create" };
}

/* --------------------------------------------------------------------------- *
 * id_token (Apple)
 * ------------------------------------------------------------------------ */

export function decodeJwt(token: string): { header: Record<string, unknown>; payload: Record<string, unknown> } | null {
  const parts = (token || "").split(".");
  if (parts.length !== 3) return null;
  try {
    const header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    if (typeof header !== "object" || typeof payload !== "object") return null;
    return { header, payload };
  } catch {
    return null;
  }
}

export type Jwk = { kty?: string; kid?: string; n?: string; e?: string; alg?: string; use?: string };

export type IdTokenChecks = {
  issuer: string;
  audience: string;
  /** Rejects a token minted for another sign-in attempt. */
  nonce?: string | null;
  now?: number;
  /** Clock skew tolerated on `exp`/`iat`, in seconds. */
  skewSeconds?: number;
};

/**
 * Verify an id_token the way OIDC requires: RS256 signature against the
 * provider's published JWKS, then issuer, audience, expiry and nonce.
 *
 * Fails closed — an unverifiable token yields null rather than being trusted
 * because it arrived over TLS.
 */
export function verifyIdToken(
  token: string,
  jwks: Jwk[],
  checks: IdTokenChecks
): Record<string, unknown> | null {
  const decoded = decodeJwt(token);
  if (!decoded) return null;
  const [headerPart, payloadPart, signaturePart] = (token || "").split(".");

  // Only the algorithm Apple publishes; anything else is a downgrade attempt.
  if (decoded.header.alg !== "RS256") return null;

  const key = selectJwk(jwks, (decoded.header.kid as string | undefined) ?? "");
  if (!key) return null;

  let valid = false;
  try {
    const publicKey = createPublicKey({ key: key as JsonWebKey, format: "jwk" });
    valid = createVerify("RSA-SHA256")
      .update(`${headerPart}.${payloadPart}`)
      .verify(publicKey, Buffer.from(signaturePart, "base64url"));
  } catch {
    return null;
  }
  if (!valid) return null;

  const payload = decoded.payload;
  if (text(payload.iss) !== checks.issuer) return null;
  const audience = payload.aud;
  const audiences = Array.isArray(audience) ? audience.map(text) : [text(audience)];
  if (!audiences.includes(checks.audience)) return null;

  const now = Math.floor((checks.now ?? Date.now()) / 1000);
  const skew = checks.skewSeconds ?? 120;
  const exp = typeof payload.exp === "number" ? payload.exp : 0;
  if (!exp || exp + skew < now) return null;
  if (checks.nonce && text(payload.nonce) !== checks.nonce) return null;

  return payload;
}

/**
 * Apple posts a `user` field (a JSON string) the FIRST time somebody authorises
 * the app — and only then, and only on the form_post response. The name it
 * carries is the only name Apple ever sends, so it is read here or not at all.
 */
export function appleUserField(raw: unknown): { name: string; email: string } | null {
  const value = typeof raw === "string" ? raw : "";
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as {
      name?: { firstName?: string; lastName?: string };
      email?: string;
    };
    const name = [parsed.name?.firstName, parsed.name?.lastName]
      .map((part) => (typeof part === "string" ? part.trim() : ""))
      .filter(Boolean)
      .join(" ");
    const email = typeof parsed.email === "string" ? parsed.email.trim().toLowerCase() : "";
    return name || email ? { name, email } : null;
  } catch {
    return null;
  }
}

/** The key the token names, else the first usable RSA key in the set. */
export function selectJwk(jwks: Jwk[], kid: string): Jwk | null {
  const rsa = (jwks || []).filter((k) => k && k.kty === "RSA" && k.n && k.e);
  if (kid) {
    const named = rsa.find((k) => k.kid === kid);
    if (named) return named;
  }
  return rsa[0] ?? null;
}

