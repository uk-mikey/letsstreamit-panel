/**
 * Time-based one-time passwords (RFC 6238) and the pieces around them.
 *
 * Deliberately dependency-free: base32, HMAC and the code algorithm are about a
 * hundred lines of `node:crypto`, and this module decides whether a *second
 * factor* is accepted — an implementation you can read end to end is worth more
 * here than a package, and it keeps the panel free of another supply-chain edge.
 *
 * It works with any standard authenticator app (Google Authenticator, Authy,
 * 1Password, Aegis, …) because it implements the RFC rather than a vendor API.
 *
 * Everything here is pure — no database, no request context — so the published
 * test vectors can be run against it directly.
 *
 * Env: none.
 */

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export const DEFAULT_DIGITS = 6;
export const DEFAULT_STEP_SECONDS = 30;
/** ±1 step tolerates a code entered just before/after the rollover. */
export const DEFAULT_WINDOW = 1;
/** 160 bits, the size RFC 4226 recommends for a shared secret. */
export const SECRET_BYTES = 20;
export const RECOVERY_CODE_COUNT = 10;

/* --------------------------------------------------------------------------- *
 * Base32 (RFC 4648, no padding) — what authenticator apps expect.
 * ------------------------------------------------------------------------ */

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

/**
 * Decode base32 as people type it: lowercase, spaces and dashes are tolerated
 * (apps display secrets grouped in fours), padding is optional. Anything that is
 * not in the alphabet throws rather than being silently skipped — a mistyped
 * secret should fail loudly, not produce a different key.
 */
export function base32Decode(input: string): Buffer {
  const clean = input
    .toUpperCase()
    .replace(/[\s-]/g, "")
    .replace(/=+$/, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) throw new Error(`invalid base32 character "${ch}"`);
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** A fresh, random shared secret, base32-encoded for an authenticator app. */
export function generateSecret(bytes = SECRET_BYTES): string {
  return base32Encode(randomBytes(bytes));
}

/* --------------------------------------------------------------------------- *
 * The codes.
 * ------------------------------------------------------------------------ */

function constantTimeEquals(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/**
 * HMAC-based one-time password (RFC 4226) — the counter-based primitive TOTP
 * builds on, exported because it is what the RFC vectors are stated in.
 */
export function hotp(key: Buffer, counter: number, digits = DEFAULT_DIGITS): string {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac("sha1", key).update(message).digest();
  // Dynamic truncation: the low nibble of the last byte picks the offset.
  const offset = digest[digest.length - 1] & 0x0f;
  const binary =
    ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff);
  return String(binary % 10 ** digits).padStart(digits, "0");
}

/** The code for a moment in time (defaults to now). */
export function totp(
  secret: string,
  atMs: number = Date.now(),
  opts: { digits?: number; step?: number } = {}
): string {
  const digits = opts.digits ?? DEFAULT_DIGITS;
  const step = opts.step ?? DEFAULT_STEP_SECONDS;
  return hotp(base32Decode(secret), Math.floor(atMs / 1000 / step), digits);
}

/** Strip what people (and password managers) paste: spaces and dashes. */
export function normalizeCode(code: string, digits = DEFAULT_DIGITS): string | null {
  const clean = String(code || "").replace(/[\s-]/g, "");
  return new RegExp(`^\\d{${digits}}$`).test(clean) ? clean : null;
}

export type TotpVerdict = { ok: true; step: number } | { ok: false };

/**
 * Is this code valid? Accepts the current step ± `window` so a slightly wrong
 * clock still works, and refuses any step at or below `afterStep` so a code can
 * only be used once (without it, a code stays valid for its whole window and
 * could be replayed by whoever saw it).
 *
 * Every candidate is compared without early exit; the codes are not secret in
 * the same sense as a password, but there is no reason to leak timing here.
 */
export function verifyTotp(
  secret: string,
  code: string,
  opts: { atMs?: number; digits?: number; step?: number; window?: number; afterStep?: number | null } = {}
): TotpVerdict {
  const digits = opts.digits ?? DEFAULT_DIGITS;
  const step = opts.step ?? DEFAULT_STEP_SECONDS;
  const window = opts.window ?? DEFAULT_WINDOW;
  const wanted = normalizeCode(code, digits);
  if (!wanted) return { ok: false };

  let key: Buffer;
  try {
    key = base32Decode(secret);
  } catch {
    return { ok: false };
  }
  if (key.length === 0) return { ok: false };

  const current = Math.floor((opts.atMs ?? Date.now()) / 1000 / step);
  let matched: number | null = null;
  for (let offset = -window; offset <= window; offset += 1) {
    const candidate = current + offset;
    if (candidate < 0) continue;
    const valid = constantTimeEquals(hotp(key, candidate, digits), wanted);
    if (valid && (matched === null || candidate > matched)) matched = candidate;
  }
  if (matched === null) return { ok: false };
  const after = opts.afterStep;
  if (typeof after === "number" && matched <= after) return { ok: false };
  return { ok: true, step: matched };
}

/* --------------------------------------------------------------------------- *
 * The provisioning URI an authenticator app scans.
 * ------------------------------------------------------------------------ */

export function otpauthUri(input: { secret: string; account: string; issuer: string }): string {
  // The two halves are encoded separately and joined with a *literal* colon:
  // the Key URI spec shows `Issuer:account` as one path segment, and a parser
  // that splits the label before percent-decoding would find no issuer if the
  // delimiter itself arrived as `%3A`. `issuer` is also sent as its own query
  // parameter, which is what apps display.
  const label = `${encodeURIComponent(input.issuer)}:${encodeURIComponent(input.account)}`;
  const params = new URLSearchParams({
    secret: input.secret,
    issuer: input.issuer,
    algorithm: "SHA1",
    digits: String(DEFAULT_DIGITS),
    period: String(DEFAULT_STEP_SECONDS),
  });
  // `label` is already encoded piecewise — encoding it again would turn the
  // delimiter into `%3A` and every `%xx` into `%25xx`.
  return `otpauth://totp/${label}?${params.toString()}`;
}

/* --------------------------------------------------------------------------- *
 * Recovery codes — what you use when the phone is gone.
 * ------------------------------------------------------------------------ */

/** No 0/O/1/I/L: these get read off paper and typed by hand. */
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/**
 * Fresh recovery codes (`XXXX-XXXX-XXXX`). Twelve characters from a 31-letter
 * alphabet is ~59 bits each, so they are not guessable — which is why a plain
 * hash is enough to store them, and why they must be shown to the user exactly
 * once.
 */
export function generateRecoveryCodes(count = RECOVERY_CODE_COUNT): string[] {
  const codes: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const raw = randomBytes(12);
    let code = "";
    for (let j = 0; j < 12; j += 1) {
      if (j > 0 && j % 4 === 0) code += "-";
      code += CODE_ALPHABET[raw[j] % CODE_ALPHABET.length];
    }
    codes.push(code);
  }
  return codes;
}

/** Case- and dash-insensitive, so a code can be typed however it comes to mind. */
export function normalizeRecoveryCode(code: string): string {
  return String(code || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

export function hashRecoveryCode(code: string): string {
  return createHash("sha256").update(normalizeRecoveryCode(code)).digest("hex");
}

export function parseRecoveryCodes(stored: string | null | undefined): string[] {
  if (!stored) return [];
  try {
    const parsed = JSON.parse(stored);
    return Array.isArray(parsed) ? parsed.filter((h): h is string => typeof h === "string") : [];
  } catch {
    return [];
  }
}

/**
 * Match a recovery code against the stored hashes. Returns the remaining hashes
 * (the used one removed) so the caller can persist a single-use code — a
 * recovery code that kept working would be a permanent second factor.
 */
export function matchRecoveryCode(
  stored: string | null | undefined,
  code: string
): { matched: boolean; remaining: string[] } {
  const hashes = parseRecoveryCodes(stored);
  const candidate = hashRecoveryCode(code);
  const index = hashes.indexOf(candidate);
  if (index === -1) return { matched: false, remaining: hashes };
  return { matched: true, remaining: hashes.filter((_, i) => i !== index) };
}
