#!/usr/bin/env tsx
/**
 * Checks for social sign-in — `src/lib/oauth-providers.ts`, the module the
 * whole handshake rests on.
 *
 *   npx tsx scripts/verify-oauth.ts
 *
 * Offline and deterministic: no database, no network, no Next runtime. The
 * provider round-trips cannot happen here, so what IS exercised is everything
 * that decides an outcome, and the four things a reviewer cannot see by looking
 * at a sign-in page:
 *
 *   * the PKCE derivation, against the RFC 7636 test vector, and the state /
 *     nonce that make a callback single-use;
 *   * Apple's client secret (a signed ES256 JWT this panel mints) and the
 *     id_token verification — against key pairs generated in this file, so a
 *     tampered token, the wrong audience or an expired one all really are
 *     rejected rather than assumed to be;
 *   * the account-linking policy, which is the one rule that can hand somebody
 *     else's account over;
 *   * the redirect rule — `next` comes straight from a URL, so an absolute or
 *     protocol-relative value would turn the callback into an open redirect.
 *
 * The database half (src/lib/oauth-store.ts) and the exchange
 * (src/lib/oauth-identity.ts) are exercised live; what is verified here is the
 * decision they delegate to.
 */

import { createSign, createVerify, generateKeyPairSync } from "node:crypto";
import {
  APPLE_SECRET_MINUTES,
  OAUTH_STATE_MINUTES,
  PROVIDERS,
  PROVIDER_ORDER,
  appleClientSecret,
  appleUserField,
  baseUrlFrom,
  buildAuthorizeUrl,
  decideOauthLink,
  decodeJwt,
  enabledProviderOptions,
  enabledProviders,
  isProviderId,
  normalizeProfile,
  pkceChallenge,
  pkcePair,
  providerCredentials,
  redirectUri,
  safeNextPath,
  selectJwk,
  signEs256,
  sameState,
  stateHash,
  verifyIdToken,
  type Env,
  type ProviderId,
} from "../src/lib/oauth-providers";
import { OAUTH_ERROR_MESSAGES, oauthErrorMessage } from "../src/lib/oauth-messages";

let failures = 0;
let checks = 0;

function section(name: string): void {
  console.log(`\n${name}`);
}
function check(label: string, ok: boolean, detail?: unknown): void {
  checks += 1;
  if (ok) {
    console.log(`  PASS  ${label}`);
    return;
  }
  failures += 1;
  console.log(`  FAIL  ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
}

const ALL: Env = {
  GOOGLE_CLIENT_ID: "g-id",
  GOOGLE_CLIENT_SECRET: "g-secret",
  MICROSOFT_CLIENT_ID: "m-id",
  MICROSOFT_CLIENT_SECRET: "m-secret",
  FACEBOOK_CLIENT_ID: "f-id",
  FACEBOOK_CLIENT_SECRET: "f-secret",
  APPLE_CLIENT_ID: "a-id",
  APPLE_CLIENT_SECRET: "a-secret",
};

// ------------------------------------------------------------------ registry

section("Registry · the four providers and nothing else");

check("every provider in the order list has a config", PROVIDER_ORDER.every((id) => !!PROVIDERS[id]));
check(
  "the order list covers every configured provider",
  PROVIDER_ORDER.length === Object.keys(PROVIDERS).length
);
check("the order is Google, Microsoft, Facebook, Apple", PROVIDER_ORDER.join(",") === "google,microsoft,facebook,apple");
check("the four ids are recognised", (["google", "microsoft", "facebook", "apple"] as string[]).every(isProviderId));
check("an invented id is not a provider", !isProviderId("github") && !isProviderId(""));
check("a prototype key is not a provider", !isProviderId("constructor") && !isProviderId("toString"));
check("only Apple posts its response back as a form", PROVIDERS.apple.formPost === true && PROVIDER_ORDER.filter((id) => PROVIDERS[id].formPost).length === 1);
check("Apple has no userinfo endpoint (its id_token is the assertion)", PROVIDERS.apple.identity.kind === "id_token");
check("the other three read a userinfo endpoint", ["google", "microsoft", "facebook"].every((id) => PROVIDERS[id as ProviderId].identity.kind === "userinfo"));
check("Facebook is the only provider without a nonce", PROVIDERS.facebook.nonce === false && ["google", "microsoft", "apple"].every((id) => PROVIDERS[id as ProviderId].nonce));
check("every provider asks for a state, not an implicit grant", PROVIDER_ORDER.every((id) => PROVIDERS[id].authorizeParams.response_type === undefined));
check("Apple is asked for name and email", PROVIDERS.apple.scopes.includes("email") && PROVIDERS.apple.scopes.includes("name"));
check("Google asks for openid", PROVIDERS.google.scopes.includes("openid"));
check("an authorization may sit unfinished for a bounded time", OAUTH_STATE_MINUTES > 0 && OAUTH_STATE_MINUTES <= 60);

// --------------------------------------------------------------- credentials

section("Credentials · opt-in per provider, never half-configured");

check("no credentials means no provider", enabledProviders({}).length === 0);
check("no providers means no options to render", enabledProviderOptions({}).length === 0);
check("an id with no secret is not offered", enabledProviders({ GOOGLE_CLIENT_ID: "x" }).length === 0);
check("a secret with no id is not offered", enabledProviders({ GOOGLE_CLIENT_SECRET: "x" }).length === 0);
check("a blank id is not offered", enabledProviders({ GOOGLE_CLIENT_ID: "   ", GOOGLE_CLIENT_SECRET: "x" }).length === 0);
check("a complete pair is offered", enabledProviders({ GOOGLE_CLIENT_ID: "x", GOOGLE_CLIENT_SECRET: "y" }).join(",") === "google");
check("whitespace around a value is trimmed", providerCredentials("google", { GOOGLE_CLIENT_ID: " x ", GOOGLE_CLIENT_SECRET: " y " })?.clientId === "x");
check("all four configured keeps the display order", enabledProviders(ALL).join(",") === PROVIDER_ORDER.join(","));
check(
  "one provider missing does not disturb the others",
  enabledProviders({ ...ALL, FACEBOOK_CLIENT_SECRET: "" }).join(",") === "google,microsoft,apple"
);
check("the options carry the display labels", enabledProviderOptions(ALL).map((o) => o.label).join(",") === "Google,Microsoft,Facebook,Apple");

// ------------------------------------------------------------------- Apple secret

section("Apple · a client secret this panel signs itself");

check("a pasted APPLE_CLIENT_SECRET is used as-is", appleClientSecret({ APPLE_CLIENT_SECRET: "pasted" }) === "pasted");
check(
  "no secret and no key material means Apple is not configured",
  appleClientSecret({ APPLE_CLIENT_ID: "a" }) === null &&
    providerCredentials("apple", { APPLE_CLIENT_ID: "a" }) === null
);

const ec = generateKeyPairSync("ec", { namedCurve: "P-256" });
const ecPem = ec.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const mintedAt = 1_700_000_000_000;
const appleSecret = appleClientSecret(
  {
    APPLE_CLIENT_ID: "com.example.web",
    APPLE_TEAM_ID: "TEAM123456",
    APPLE_KEY_ID: "KEY1234567",
    APPLE_PRIVATE_KEY: ecPem,
  },
  mintedAt
);

check("key material produces a secret", typeof appleSecret === "string" && appleSecret.split(".").length === 3);
const secretParts = (appleSecret || "").split(".");
check("the client secret is an ES256 JWT", decodeJwt(appleSecret || "")?.header.alg === "ES256");
check("the client secret names the key id", decodeJwt(appleSecret || "")?.header.kid === "KEY1234567");
check(
  "the client secret claims the team, the services id and Apple",
  (() => {
    const payload = decodeJwt(appleSecret || "")?.payload;
    return (
      payload?.iss === "TEAM123456" &&
      payload?.sub === "com.example.web" &&
      payload?.aud === "https://appleid.apple.com"
    );
  })()
);
check(
  "the client secret expires, and not in the past",
  (() => {
    const payload = decodeJwt(appleSecret || "")?.payload;
    const iat = typeof payload?.iat === "number" ? payload.iat : 0;
    const exp = typeof payload?.exp === "number" ? payload.exp : 0;
    return iat === Math.floor(mintedAt / 1000) && exp - iat === APPLE_SECRET_MINUTES * 60;
  })()
);
check(
  "the client secret really is signed by that key",
  !!appleSecret &&
    createVerify("sha256")
      .update(`${secretParts[0]}.${secretParts[1]}`)
      .verify({ key: ec.publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(secretParts[2], "base64url"))
);
check(
  "a PEM with literal backslash-n newlines still parses",
  typeof appleClientSecret(
    {
      APPLE_CLIENT_ID: "a",
      APPLE_TEAM_ID: "t",
      APPLE_KEY_ID: "k",
      APPLE_PRIVATE_KEY: ecPem.replace(/\n/g, "\\n"),
    },
    mintedAt
  ) === "string"
);
check(
  "unusable key material is refused instead of throwing",
  appleClientSecret({ APPLE_CLIENT_ID: "a", APPLE_TEAM_ID: "t", APPLE_KEY_ID: "k", APPLE_PRIVATE_KEY: "not-a-pem" }, mintedAt) === null
);

// ------------------------------------------------------------------------- PKCE

section("PKCE · the verifier never leaves the server");

// RFC 7636, appendix B — the worked example from the specification.
const RFC_VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const RFC_CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

check("the RFC 7636 vector derives the documented challenge", pkceChallenge(RFC_VERIFIER) === RFC_CHALLENGE);
check("a generated verifier is inside the allowed length", pkcePair().verifier.length >= 43 && pkcePair().verifier.length <= 128);
check("the challenge is the S256 of the verifier", (() => {
  const pair = pkcePair();
  return pair.challenge === pkceChallenge(pair.verifier) && pair.challenge !== pair.verifier;
})());
check("two pairs never repeat", pkcePair().verifier !== pkcePair().verifier);
check("the verifier and challenge are URL-safe", (() => {
  const pair = pkcePair();
  return /^[A-Za-z0-9_-]+$/.test(pair.verifier) && /^[A-Za-z0-9_-]+$/.test(pair.challenge);
})());
check("the challenge is 43 characters (a base64url SHA-256)", pkcePair().challenge.length === 43);

// ---------------------------------------------------------------- state

section("State · a callback is single-use and unforgeable");

check("the state hash is hexadecimal and fixed width", /^[0-9a-f]{64}$/.test(stateHash("abc")));
check("the same state hashes the same way", stateHash("abc") === stateHash("abc"));
check("different states hash differently", stateHash("abc") !== stateHash("abd"));
check("the raw state is not recoverable from the hash", !stateHash("abc").includes("abc"));
check("identical states match", sameState("abc", "abc"));
check("different states do not", !sameState("abc", "abd"));
check("a length difference does not match", !sameState("abc", "abcd"));
check("an empty state never matches, not even itself", !sameState("", ""));

// ----------------------------------------------------------- authorize URL

section("Authorize URL · every parameter the provider needs");

const googleUrl = new URL(
  buildAuthorizeUrl("google", {
    redirectUri: "https://panel.example.com/api/auth/oauth/google/callback",
    state: "STATE",
    codeChallenge: "CHALLENGE",
    nonce: "NONCE",
  }, ALL)
);

check("Google authorizes at accounts.google.com", googleUrl.origin === "https://accounts.google.com");
check("the client id is sent", googleUrl.searchParams.get("client_id") === "g-id");
check("the redirect uri is sent verbatim", googleUrl.searchParams.get("redirect_uri") === "https://panel.example.com/api/auth/oauth/google/callback");
check("the grant is an authorization code", googleUrl.searchParams.get("response_type") === "code");
check("the state is sent", googleUrl.searchParams.get("state") === "STATE");
check("PKCE is sent, with the S256 method", googleUrl.searchParams.get("code_challenge") === "CHALLENGE" && googleUrl.searchParams.get("code_challenge_method") === "S256");
check("the nonce is sent", googleUrl.searchParams.get("nonce") === "NONCE");
check("the scopes are space separated", googleUrl.searchParams.get("scope") === "openid email profile");
check("Google is asked to pick an account", googleUrl.searchParams.get("prompt") === "select_account");

const appleUrl = new URL(
  buildAuthorizeUrl("apple", { redirectUri: "https://p/cb", state: "S", codeChallenge: "C", nonce: "N" }, ALL)
);
check("Apple authorizes at appleid.apple.com", appleUrl.origin === "https://appleid.apple.com");
check("Apple is asked to post the response back", appleUrl.searchParams.get("response_mode") === "form_post");
check("Apple's redirect uri is used as given", appleUrl.searchParams.get("redirect_uri") === "https://p/cb");

const fbUrl = new URL(buildAuthorizeUrl("facebook", { redirectUri: "https://p/cb", state: "S", codeChallenge: "C", nonce: "N" }, ALL));
check("Facebook does not receive a nonce", fbUrl.searchParams.get("nonce") === null);
check("Facebook still receives PKCE", fbUrl.searchParams.get("code_challenge") === "C");
check("Facebook asks for the profile and the email", fbUrl.searchParams.get("scope") === "public_profile email");

check(
  "Microsoft defaults to the common tenant",
  new URL(buildAuthorizeUrl("microsoft", { redirectUri: "https://p/cb", state: "S", codeChallenge: "C", nonce: "N" }, ALL)).pathname.startsWith("/common/")
);
check(
  "a configured tenant is honoured",
  new URL(
    buildAuthorizeUrl("microsoft", { redirectUri: "https://p/cb", state: "S", codeChallenge: "C", nonce: "N" }, { ...ALL, MICROSOFT_TENANT: "contoso.example" })
  ).pathname.startsWith("/contoso.example/")
);
check(
  "a tenant that is not a plain name is ignored, not injected",
  new URL(
    buildAuthorizeUrl("microsoft", { redirectUri: "https://p/cb", state: "S", codeChallenge: "C", nonce: "N" }, { ...ALL, MICROSOFT_TENANT: "../../evil" })
  ).pathname.startsWith("/common/")
);
check(
  "a login hint is passed through when given",
  new URL(
    buildAuthorizeUrl("google", { redirectUri: "https://p/cb", state: "S", codeChallenge: "C", nonce: "N", loginHint: "a@b.com" }, ALL)
  ).searchParams.get("login_hint") === "a@b.com"
);
check("building a URL for an unconfigured provider refuses", (() => {
  try {
    buildAuthorizeUrl("google", { redirectUri: "https://p/cb", state: "S", codeChallenge: "C", nonce: "N" }, {});
    return false;
  } catch {
    return true;
  }
})());

section("Redirect URI · what is registered at the provider");

check("a bare origin becomes the callback path", redirectUri("https://panel.example.com", "google") === "https://panel.example.com/api/auth/oauth/google/callback");
check("a trailing slash is not doubled", redirectUri("https://panel.example.com/", "apple") === "https://panel.example.com/api/auth/oauth/apple/callback");
check("each provider gets its own callback", redirectUri("https://p", "facebook") !== redirectUri("https://p", "microsoft"));

section("Origin · derived from the request, overridable for a proxy");

check("APP_URL wins when set", baseUrlFrom({ appUrl: "https://radio.example.com", proto: "http", host: "10.0.0.1" }) === "https://radio.example.com");
check("a trailing slash on APP_URL is trimmed", baseUrlFrom({ appUrl: "https://radio.example.com/" }) === "https://radio.example.com");
check("the forwarded host and scheme are used", baseUrlFrom({ proto: "https", host: "panel.example.com" }) === "https://panel.example.com");
check("a proxy list takes the first value", baseUrlFrom({ proto: "https, http", host: "panel.example.com, internal" }) === "https://panel.example.com");
check("a plain install defaults to http, not https", baseUrlFrom({ host: "192.168.1.10:3000" }) === "http://192.168.1.10:3000");
check("an unexpected scheme is not trusted", baseUrlFrom({ proto: "ftp", host: "panel.example.com" }) === "http://panel.example.com");
check("no host means no base to build from", baseUrlFrom({ proto: "https" }) === "");

section("Post-sign-in destination · only a same-site path");

check("a dashboard path is kept", safeNextPath("/dashboard") === "/dashboard");
check("a nested path is kept", safeNextPath("/s/nova/charts") === "/s/nova/charts");
check("a missing value falls back", safeNextPath(null) === "/dashboard" && safeNextPath("") === "/dashboard");
check("an absolute URL is refused", safeNextPath("https://evil.example.com") === "/dashboard");
check("a protocol-relative URL is refused", safeNextPath("//evil.example.com") === "/dashboard");
check("a backslash trick is refused", safeNextPath("/\\evil.example.com") === "/dashboard" && safeNextPath("\\evil") === "/dashboard");
check("a path smuggling a backslash is refused", safeNextPath("/a\\b") === "/dashboard");
check("the fallback is configurable", safeNextPath(null, "/") === "/");

// -------------------------------------------------------------- profiles

section("Profiles · four shapes, one record");

check("Google reports a verified address", (() => {
  const p = normalizeProfile("google", { sub: "123", email: "DJ@Example.COM ", email_verified: true, name: "DJ Nova" });
  return p?.providerUserId === "123" && p.email === "dj@example.com" && p.emailVerified && p.name === "DJ Nova";
})());
check("Google's string \"true\" counts as verified", normalizeProfile("google", { sub: "1", email: "a@b.c", email_verified: "true" })?.emailVerified === true);
check("Google's absent flag is not verified", normalizeProfile("google", { sub: "1", email: "a@b.c" })?.emailVerified === false);
check("Google without a subject is not an identity", normalizeProfile("google", { email: "a@b.c" }) === null);
check("Google falls back to given_name", normalizeProfile("google", { sub: "1", given_name: "Nova" })?.name === "Nova");

check("Microsoft uses its subject", normalizeProfile("microsoft", { sub: "ms-1", email: "a@b.c", name: "A" })?.providerUserId === "ms-1");
check("Microsoft vouches for the address it reports", normalizeProfile("microsoft", { sub: "1", email: "a@b.c" })?.emailVerified === true);
check("Microsoft falls back to preferred_username", normalizeProfile("microsoft", { sub: "1", preferred_username: "DJ@B.C" })?.email === "dj@b.c");
check("Microsoft without an address is unverified and blank", (() => {
  const p = normalizeProfile("microsoft", { sub: "1", name: "A" });
  return p?.email === "" && p.emailVerified === false;
})());
check("Microsoft accepts an object id", normalizeProfile("microsoft", { oid: "oid-1", email: "a@b.c" })?.providerUserId === "oid-1");

check("Facebook identifies by its own id", normalizeProfile("facebook", { id: "fb-1", name: "A", email: "a@b.c" })?.providerUserId === "fb-1");
check("Facebook addresses are never treated as verified", normalizeProfile("facebook", { id: "1", email: "a@b.c" })?.emailVerified === false);
check("Facebook without an id is not an identity", normalizeProfile("facebook", { email: "a@b.c" }) === null);
check("Facebook may share no address at all", normalizeProfile("facebook", { id: "1", name: "A" })?.email === "");

check("Apple identifies by sub", normalizeProfile("apple", { sub: "ap-1", email: "a@b.c", email_verified: "true" })?.providerUserId === "ap-1");
check("Apple's verification flag is read", normalizeProfile("apple", { sub: "1", email: "a@b.c", email_verified: "false" })?.emailVerified === false);
check("Apple's absent flag is not verified", normalizeProfile("apple", { sub: "1", email: "a@b.c" })?.emailVerified === false);
check("Apple without a subject is not an identity", normalizeProfile("apple", { email: "a@b.c" }) === null);

check("a null profile is not an identity", normalizeProfile("google", null) === null);
check("a non-string id is not an identity", normalizeProfile("google", { sub: 12 as unknown as string }) === null);

section("Apple's one-time user field");

check("first and last become one name", appleUserField(JSON.stringify({ name: { firstName: "DJ", lastName: "Nova" }, email: "A@B.C" }))?.name === "DJ Nova");
check("the address is lower-cased", appleUserField(JSON.stringify({ email: "A@B.C" }))?.email === "a@b.c");
check("a missing half of the name is fine", appleUserField(JSON.stringify({ name: { firstName: "DJ" } }))?.name === "DJ");
check("an absent field is nothing", appleUserField("") === null && appleUserField(undefined) === null);
check("malformed JSON is not a crash", appleUserField("{oops") === null);
check("an empty object carries nothing", appleUserField("{}") === null);

// --------------------------------------------------------- id_token verification

section("id_token · verified, not merely received");

const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const rsaJwk = rsa.publicKey.export({ format: "jwk" }) as { kty: string; n: string; e: string };
const KEYS = [{ ...rsaJwk, kid: "apple-key-1", alg: "RS256" }];

function signRs256(payload: Record<string, unknown>, kid = "apple-key-1", alg = "RS256"): string {
  const enc = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const input = `${enc({ alg, kid, typ: "JWT" })}.${enc(payload)}`;
  const signature = createSign("RSA-SHA256").update(input).sign(rsa.privateKey);
  return `${input}.${signature.toString("base64url")}`;
}

const ISS = "https://appleid.apple.com";
const AUD = "com.example.web";
const NOW = 1_700_000_000_000;
const basePayload = {
  iss: ISS,
  aud: AUD,
  sub: "apple-subject",
  email: "a@b.c",
  email_verified: "true",
  nonce: "NONCE",
  iat: Math.floor(NOW / 1000) - 60,
  exp: Math.floor(NOW / 1000) + 600,
};
const checksForToken = { issuer: ISS, audience: AUD, nonce: "NONCE", now: NOW };

check("a correctly signed token is accepted", verifyIdToken(signRs256(basePayload), KEYS, checksForToken)?.["sub"] === "apple-subject");
check("a token signed by another key is refused", (() => {
  const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const enc = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const input = `${enc({ alg: "RS256", kid: "apple-key-1", typ: "JWT" })}.${enc(basePayload)}`;
  const signature = createSign("RSA-SHA256").update(input).sign(other.privateKey);
  return verifyIdToken(`${input}.${signature.toString("base64url")}`, KEYS, checksForToken) === null;
})());
check("a tampered payload is refused", (() => {
  const token = signRs256(basePayload);
  const [h, , s] = token.split(".");
  const forged = Buffer.from(JSON.stringify({ ...basePayload, sub: "attacker" })).toString("base64url");
  return verifyIdToken(`${h}.${forged}.${s}`, KEYS, checksForToken) === null;
})());
check("another audience is refused", verifyIdToken(signRs256(basePayload), KEYS, { ...checksForToken, audience: "com.other.app" }) === null);
check("another issuer is refused", verifyIdToken(signRs256(basePayload), KEYS, { ...checksForToken, issuer: "https://evil.example.com" }) === null);
check("an expired token is refused", verifyIdToken(signRs256({ ...basePayload, exp: Math.floor(NOW / 1000) - 3600 }), KEYS, checksForToken) === null);
check("a token with no expiry is refused", verifyIdToken(signRs256({ ...basePayload, exp: undefined }), KEYS, checksForToken) === null);
check("the wrong nonce is refused", verifyIdToken(signRs256(basePayload), KEYS, { ...checksForToken, nonce: "OTHER" }) === null);
check("a nonce is required when the attempt had one", verifyIdToken(signRs256({ ...basePayload, nonce: undefined }), KEYS, checksForToken) === null);
check("the algorithm is pinned to RS256", verifyIdToken(signRs256(basePayload, "apple-key-1", "none"), KEYS, checksForToken) === null);
check("an aud list containing the client id is accepted", (() => {
  const payload = { ...basePayload, aud: ["com.other.app", AUD] };
  return verifyIdToken(signRs256(payload), KEYS, checksForToken)?.["sub"] === "apple-subject";
})());
check("a handful of seconds of clock skew is tolerated", verifyIdToken(signRs256({ ...basePayload, exp: Math.floor(NOW / 1000) - 30 }), KEYS, checksForToken) !== null);
check("an unknown key id falls back to the published RSA key", verifyIdToken(signRs256(basePayload, "rotated-key"), KEYS, checksForToken) !== null);
check("no keys at all means no verification", verifyIdToken(signRs256(basePayload), [], checksForToken) === null);
check("a malformed token is refused", verifyIdToken("not.a.jwt", KEYS, checksForToken) === null && verifyIdToken("", KEYS, checksForToken) === null);
check("a non-RSA key is never selected", selectJwk([{ kty: "EC", kid: "x" } as never], "x") === null);
check("the named key wins over the first", selectJwk([{ kty: "RSA", kid: "a", n: "1", e: "2" }, { kty: "RSA", kid: "b", n: "3", e: "4" }], "b")?.n === "3");
check("a JWK without a modulus is unusable", selectJwk([{ kty: "RSA", kid: "a" }], "a") === null);

check("decodeJwt reads a payload", decodeJwt(signRs256(basePayload))?.payload["sub"] === "apple-subject");
check("decodeJwt refuses a two-part token", decodeJwt("a.b") === null);
check("decodeJwt refuses nonsense", decodeJwt("@@@@") === null);
check("signEs256 refuses a key that is not a key", (() => {
  try {
    signEs256({ alg: "ES256" }, { sub: "x" }, "not-a-pem");
    return false;
  } catch {
    return true;
  }
})());

// ------------------------------------------------------- the linking policy

section("Linking policy · who a provider identity may sign in as");

check("a known link signs in as its own account", decideOauthLink({ linked: { suspended: false }, email: "", emailVerified: false, existing: null }).action === "use-linked");
check("a known link ignores a changed address", decideOauthLink({ linked: { suspended: false }, email: "new@b.c", emailVerified: true, existing: { suspended: false } }).action === "use-linked");
check("a suspended linked account is refused", (() => {
  const d = decideOauthLink({ linked: { suspended: true }, email: "a@b.c", emailVerified: true, existing: null });
  return d.action === "refuse" && d.code === "suspended";
})());
check("no address and no link means no account", (() => {
  const d = decideOauthLink({ linked: null, email: "", emailVerified: false, existing: null });
  return d.action === "refuse" && d.code === "no_email";
})());
check("a fresh verified address creates an account", decideOauthLink({ linked: null, email: "a@b.c", emailVerified: true, existing: null }).action === "create");
check("a fresh unverified address also creates one", decideOauthLink({ linked: null, email: "a@b.c", emailVerified: false, existing: null }).action === "create");
check("a verified address adopts the existing account", decideOauthLink({ linked: null, email: "a@b.c", emailVerified: true, existing: { suspended: false } }).action === "link-existing");
check("an UNVERIFIED address never adopts an existing account", (() => {
  const d = decideOauthLink({ linked: null, email: "a@b.c", emailVerified: false, existing: { suspended: false } });
  return d.action === "refuse" && d.code === "email_taken";
})());
check("a suspended existing account is refused rather than adopted", (() => {
  const d = decideOauthLink({ linked: null, email: "a@b.c", emailVerified: true, existing: { suspended: true } });
  return d.action === "refuse" && d.code === "suspended";
})());
check("refusing leaves the decision to adoption, not creation", decideOauthLink({ linked: null, email: "a@b.c", emailVerified: false, existing: { suspended: false } }).action !== "create");

section("Failure copy · every code the callback can send has a sentence");

check(
  "each of the callback's codes has a message",
  ["denied", "state", "exchange", "profile", "not_configured", "provider", "no_email", "email_taken", "suspended", "failed"].every((code) => typeof OAUTH_ERROR_MESSAGES[code] === "string")
);
check("a known code resolves to its own sentence", oauthErrorMessage("denied") === OAUTH_ERROR_MESSAGES.denied);
check("an unknown code falls back to a generic one", oauthErrorMessage("something-else") === OAUTH_ERROR_MESSAGES.failed);
check("no code means no message", oauthErrorMessage(null) === null && oauthErrorMessage("") === null);
check("a message never leaks provider or database detail", !/fetch|SQL|token|grant/i.test(OAUTH_ERROR_MESSAGES.exchange + OAUTH_ERROR_MESSAGES.profile + OAUTH_ERROR_MESSAGES.failed));

console.log(`\n${checks} checks · ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
process.exit(failures === 0 ? 0 : 1);
