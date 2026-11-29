/**
 * Signed tune-in tokens (members-only streams).
 *
 * A members-only station can only be listened to through the panel, because the
 * proxy is where the membership check happens. That is fine for the web player
 * and useless for a native app, a hardware radio or a VLC playlist — none of
 * them can send the panel's session cookie. A token is the smallest thing that
 * fixes that: `GET /api/stations/<id>/stream?token=…` carries the listener's
 * entitlement in the URL, expires on its own, and never travels near the mount.
 *
 * The signing key is the station's own source password. It is already a secret
 * the panel holds, it is per station (a token cannot be replayed against another
 * station, checked below as well), and rotating it — "clear source password" —
 * invalidates every outstanding link, which is the behaviour an operator
 * expects. Tokens are minted only after the membership check has passed
 * (src/app/api/stations/[id]/stream-token/route.ts), so verification here is a
 * signature and expiry test, not a second database round trip.
 */
import crypto from "node:crypto";

export type StreamTokenPayload = {
  /** Station the token was minted for. */
  stationId: string;
  /** Account the entitlement belongs to. */
  userId: string;
  /** Unix ms after which the token is refused. */
  expiresAt: number;
};

const MIN_TTL_SECONDS = 60;
const MAX_TTL_SECONDS = 24 * 60 * 60;
export const DEFAULT_STREAM_TOKEN_TTL = 60 * 60;

function b64url(input: Buffer): string {
  return input.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function unb64url(input: string): Buffer {
  return Buffer.from(input.replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

function signature(secret: string, body: string): string {
  return b64url(crypto.createHmac("sha256", secret).update(body).digest());
}

/** Mint one token. `ttlSeconds` is clamped to a minute … a day. */
export function mintStreamToken(
  secret: string,
  input: { stationId: string; userId: string; ttlSeconds?: number }
): { token: string; expiresAt: number } {
  const ttl = Math.max(MIN_TTL_SECONDS, Math.min(MAX_TTL_SECONDS, Math.round(input.ttlSeconds ?? DEFAULT_STREAM_TOKEN_TTL)));
  const expiresAt = Date.now() + ttl * 1000;
  const body = b64url(Buffer.from(JSON.stringify({ s: input.stationId, u: input.userId, e: expiresAt })));
  return { token: `${body}.${signature(secret, body)}`, expiresAt };
}

/**
 * Verify a token for this station. Returns the listener it was minted for, or
 * null for anything wrong — bad shape, wrong station, bad signature, expired.
 */
export function verifyStreamToken(secret: string, stationId: string, token: string): { userId: string } | null {
  if (!secret || typeof token !== "string" || token.length > 1024) return null;
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  const expected = signature(secret, body);
  const given = Buffer.from(sig);
  const want = Buffer.from(expected);
  // Length is compared first because timingSafeEqual throws on different lengths.
  if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(unb64url(body).toString("utf8"));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const payload = parsed as Partial<StreamTokenPayload>;
  if (payload.stationId !== stationId || typeof payload.userId !== "string" || !payload.userId) return null;
  if (typeof payload.expiresAt !== "number" || payload.expiresAt <= Date.now()) return null;
  return { userId: payload.userId };
}
