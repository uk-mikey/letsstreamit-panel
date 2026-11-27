/**
 * Cloudflare Turnstile — keys and server-side verification.
 *
 * Turnstile is opt-in: an install that sets no keys keeps working exactly as
 * before (no widget is rendered and no token is required). Once a secret key is
 * configured the check becomes mandatory and fails closed, so a Cloudflare
 * outage locks sign-in rather than letting bots through.
 *
 * Keys come from the environment or from **Admin → Server settings → Turnstile**,
 * with the environment winning per field — a container or a systemd unit is a
 * better home for a secret than a database row, and that is what this install
 * already documented. `resolveTurnstile` (src/lib/turnstile-shared.ts) decides
 * that, so the panel can tell an operator when a value they just saved is being
 * overridden.
 *
 * **The stored keys are read on every check, deliberately uncached.** A TTL
 * cache here was the obvious thing to write and it was wrong: Next compiles an
 * API route and a page into separate module instances, so the invalidation that
 * ran in the admin route never reached the one the sign-in page reads — a key
 * saved in the panel took up to a minute to appear on the form, and enabling
 * the check left sign-in unprotected for that minute. Parsing the setting is one
 * indexed lookup on a two-row table, next to a bcrypt verification it is not
 * worth caching; being current is worth much more.
 */

import net from "node:net";
import { inAnyCidr } from "./net-guard";
import { getSettings, setSetting } from "./settings";
import {
  PROBE_TOKEN,
  classifySiteverify,
  keyTestVerdict,
  resolveTurnstile,
  siteverifyCodes,
  type KeyTestVerdict,
  type ResolvedTurnstile,
  type SiteverifyPayload,
} from "./turnstile-shared";

const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

/* --------------------------------------------------------------------------- *
 * Keys
 * ------------------------------------------------------------------------ */

function envKeys(): { siteKey: string; secretKey: string } {
  return {
    siteKey: process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || process.env.TURNSTILE_SITE_KEY || "",
    secretKey: process.env.TURNSTILE_SECRET_KEY || "",
  };
}

/** The keys in force, and where each came from. */
export async function turnstileConfig(): Promise<ResolvedTurnstile> {
  let storedSite = "";
  let storedSecret = "";
  try {
    const stored = await getSettings(["turnstile_site_key", "turnstile_secret_key"]);
    storedSite = (stored.turnstile_site_key || "").trim();
    storedSecret = (stored.turnstile_secret_key || "").trim();
  } catch {
    // A database hiccup must not take sign-in down with it: treated as unset,
    // which leaves verification skipped exactly as an unconfigured install.
  }
  return resolveTurnstile(envKeys(), { siteKey: storedSite, secretKey: storedSecret });
}

/** Public site key — safe to hand to the browser. */
export async function turnstileSiteKey(): Promise<string> {
  return (await turnstileConfig()).siteKey;
}

/** True when a site key is configured, so a widget can be rendered. */
export async function turnstileEnabled(): Promise<boolean> {
  return (await turnstileConfig()).enabled;
}

/**
 * Save keys from the admin panel. A field that is not supplied (or is empty) is
 * left alone — clearing is its own action, so "I only wanted to fix the site
 * key" cannot silently wipe the secret.
 */
export async function saveTurnstileKeys(input: {
  siteKey?: string;
  secretKey?: string;
}): Promise<ResolvedTurnstile> {
  const siteKey = (input.siteKey || "").trim();
  const secretKey = (input.secretKey || "").trim();
  if (siteKey) await setSetting("turnstile_site_key", siteKey);
  if (secretKey) await setSetting("turnstile_secret_key", secretKey);
  return turnstileConfig();
}

/** Remove both stored keys (the environment, if set, still applies). */
export async function clearTurnstileKeys(): Promise<ResolvedTurnstile> {
  await setSetting("turnstile_site_key", "");
  await setSetting("turnstile_secret_key", "");
  return turnstileConfig();
}

/* --------------------------------------------------------------------------- *
 * Verification
 * ------------------------------------------------------------------------ */

export type TurnstileResult =
  | { ok: true; skipped: true }
  | { ok: true; skipped?: false }
  | { ok: false; error: string };

async function siteverify(secret: string, response: string, remoteIp?: string | null): Promise<
  { reached: true; ok: boolean; payload: SiteverifyPayload } | { reached: false }
> {
  const form = new URLSearchParams({ secret, response });
  if (remoteIp) form.set("remoteip", remoteIp);

  try {
    const res = await fetch(SITEVERIFY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
      signal: AbortSignal.timeout(8000),
      cache: "no-store",
    });
    let payload: SiteverifyPayload = {};
    try {
      payload = (await res.json()) as SiteverifyPayload;
    } catch {
      payload = {};
    }
    return { reached: true, ok: res.ok, payload };
  } catch (err) {
    console.error("[turnstile] siteverify unreachable:", (err as Error).message);
    return { reached: false };
  }
}

/**
 * Verify a widget token with Cloudflare.
 *
 * `remoteIp` is optional but recommended — it lets Cloudflare apply its own
 * abuse heuristics to the request.
 */
export async function verifyTurnstile(
  token: string | undefined | null,
  remoteIp?: string | null
): Promise<TurnstileResult> {
  const { secretKey } = await turnstileConfig();
  // Not configured → nothing to enforce (self-hosted default).
  if (!secretKey) return { ok: true, skipped: true };

  if (!token) {
    return { ok: false, error: "Please complete the anti-bot check." };
  }

  const unavailable = {
    ok: false as const,
    error: "Anti-bot verification is unavailable right now. Please try again shortly.",
  };

  const result = await siteverify(secretKey, token, remoteIp);
  if (!result.reached) return unavailable;

  // A bad/missing secret key is an operator misconfiguration, not a transient
  // outage — Cloudflare answers 400. Retrying cannot fix it, so log it loudly
  // and still fail closed rather than silently allowing traffic through.
  if (classifySiteverify(result.payload) === "bad-secret") {
    console.error(
      "[turnstile] the configured secret is invalid or missing — check Admin → Server settings → Turnstile (or TURNSTILE_SECRET_KEY)."
    );
    return {
      ok: false,
      error: "Anti-bot verification is misconfigured on this server. Please try again later.",
    };
  }

  // Fail closed: the check is on, so we cannot vouch for this request.
  if (!result.ok) return unavailable;

  if (result.payload.success !== true) {
    console.warn(
      "[turnstile] verification failed:",
      siteverifyCodes(result.payload).join(", ") || "unknown"
    );
    return { ok: false, error: "Anti-bot verification failed. Please try again." };
  }
  return { ok: true };
}

/**
 * Probe the configured secret with Cloudflare's documented dummy token.
 *
 * The token is meant to be refused, so a refusal *of the token* is the pass —
 * only a complaint about the secret means the key is wrong. See
 * `keyTestVerdict` for why that distinction is the whole point.
 */
export async function testTurnstileKeys(): Promise<KeyTestVerdict> {
  const { secretKey } = await turnstileConfig();
  if (!secretKey) {
    return {
      ok: false,
      status: "refused",
      message: "No secret key is configured yet — save one first, then test.",
      codes: [],
    };
  }
  const result = await siteverify(secretKey, PROBE_TOKEN);
  if (!result.reached) return keyTestVerdict("unreachable");
  return keyTestVerdict(classifySiteverify(result.payload), siteverifyCodes(result.payload));
}

/* --------------------------------------------------------------------------- *
 * The client's address
 * ------------------------------------------------------------------------ */

/**
 * Normalise one address, or null when it is not one.
 *
 * Only a real address is accepted, and only in one spelling: `::ffff:1.2.3.4`
 * becomes `1.2.3.4`, an IPv6 address is lower-cased, and a `[::1]:443` style
 * value is unwrapped. This matters because the value is hashed into a visitor
 * identity (`visitorHash` in src/lib/fingerprint.ts) — if one address had two
 * spellings, the same caller would get two identities and half of its history
 * would be invisible to every rate limit.
 */
export function normalizeClientAddress(value: string | null | undefined): string | null {
  if (!value) return null;
  let text = value.trim().toLowerCase();
  if (!text) return null;
  // `[::1]` / `[::1]:443` — the bracketed form URL#hostname uses.
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(text);
  if (bracketed) text = bracketed[1];
  // An IPv4-mapped IPv6 address is the IPv4 address it carries.
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text);
  if (mapped) text = mapped[1];
  // `1.2.3.4:5678` — a bare host:port, which is how some proxies report it.
  const withPort = /^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/.exec(text);
  if (withPort) text = withPort[1];
  return net.isIP(text) === 0 ? null : text;
}

/**
 * Cloudflare's published edge networks — <https://www.cloudflare.com/ips-v4> and
 * <https://www.cloudflare.com/ips-v6>. Used only to recognise that the peer this
 * panel was connected *by* is Cloudflare's edge, which is what makes
 * `CF-Connecting-IP` trustworthy (see {@link clientIp}). Cloudflare changes this
 * list rarely; when it does, an address that is no longer recognised falls back
 * to the peer address below, which is safe — just less precise.
 */
const CLOUDFLARE_EDGE = [
  "173.245.48.0/20",
  "103.21.244.0/22",
  "103.22.200.0/22",
  "103.31.4.0/22",
  "141.101.64.0/18",
  "108.162.192.0/18",
  "190.93.240.0/20",
  "188.114.96.0/20",
  "197.234.240.0/22",
  "198.41.128.0/17",
  "162.158.0.0/15",
  "104.16.0.0/13",
  "104.24.0.0/14",
  "172.64.0.0/13",
  "131.0.72.0/22",
  "2400:cb00::/32",
  "2606:4700::/32",
  "2803:f800::/32",
  "2405:b500::/32",
  "2405:8100::/32",
  "2a06:98c0::/29",
  "2c0f:f248::/32",
];

/**
 * The client's address, from the proxy headers this install actually sets.
 *
 * **Which header is believed, and why.** Every rate limit in the panel (the
 * sign-in throttle, song requests, tips, newsletter, message forms) is keyed by IP + user
 * agent, so a caller who can choose their own IP is a caller who can choose a
 * fresh budget for every attempt — which is exactly what a bot does. A header is
 * therefore only read from a proxy that *overwrote* it:
 *
 *   1. `X-Real-IP` — this install's own nginx vhost sets it to `$remote_addr`,
 *      which **replaces** whatever the client sent. One address, no list to hide
 *      in, and it is the peer nginx itself connected from.
 *   2. `CF-Connecting-IP` — the visitor's real address, written by Cloudflare
 *      (<https://developers.cloudflare.com/fundamentals/reference/http-headers/>),
 *      and believed **only when the peer above is inside Cloudflare's edge
 *      ranges**. An install with no Cloudflare in front would otherwise let any
 *      caller pick their own IP by sending this header — the failure mode that
 *      makes "just read CF-Connecting-IP" dangerous. Cloudflare also strips an
 *      incoming `X-Real-IP`, so on a proxied zone the peer really is the edge.
 *      Without this branch every visitor behind Cloudflare would share the edge
 *      address and one flood would spend the whole panel's budget.
 *   3. `X-Forwarded-For` — when neither of the above is usable (a different
 *      proxy, or the panel reached directly). The panel's own install uses
 *      `$proxy_add_x_forwarded_for`, which *appends* the peer, so the **last**
 *      entry is the one the nearest proxy saw; earlier entries were typed by the
 *      client. Reading the *first* entry (what the panel used to do) let
 *      `X-Forwarded-For: <random>` mint an unlimited number of identities behind
 *      a proxy.
 *
 * A value that is not an address is ignored rather than hashed, so neither a
 * comma-stuffed header nor junk can split one caller into two identities. With
 * nothing usable the answer is `null`, and the callers hash that into a single
 * shared bucket — stricter than inventing an identity nobody earned.
 *
 * **What this cannot do.** A panel reachable *directly*, with no proxy in front
 * (a LAN install on port 3000), has no way to tell a forged header from a real
 * one: Node hands a Next route handler no peer address. The headers above are
 * trustworthy exactly because the proxy that fronts the panel rewrites them —
 * which is the install.sh vhost, or any proxy configured the same way.
 */
export function clientIp(headers: Headers): string | null {
  const peer = normalizeClientAddress(headers.get("x-real-ip"));
  if (peer) {
    if (inAnyCidr(peer, CLOUDFLARE_EDGE)) {
      const connecting = normalizeClientAddress(headers.get("cf-connecting-ip"));
      if (connecting) return connecting;
    }
    return peer;
  }

  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    const chain = forwarded.split(",");
    for (let i = chain.length - 1; i >= 0; i -= 1) {
      const address = normalizeClientAddress(chain[i]);
      if (address) return address;
    }
  }
  return null;
}
