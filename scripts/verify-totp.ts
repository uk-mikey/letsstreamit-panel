#!/usr/bin/env tsx
/**
 * Conformance checks for `src/lib/totp.ts`.
 *
 *   npx tsx scripts/verify-totp.ts
 *
 * Two-factor authentication is only as good as the algorithm underneath it, so
 * this runs the module against the published vectors instead of trusting it:
 *
 *   - RFC 4226 Appendix D — the HOTP vectors (the primitive)
 *   - RFC 6238 Appendix B — the TOTP vectors (SHA-1 seed "12345678901234567890")
 *   - RFC 4648 Section 10 — base32 round-trips
 *
 * plus the behaviours the panel depends on: a single-use step, tolerance for a
 * clock that is one step out, and a recovery code that can only be spent once.
 */

import {
  DEFAULT_DIGITS,
  base32Decode,
  base32Encode,
  generateRecoveryCodes,
  generateSecret,
  hashRecoveryCode,
  hotp,
  matchRecoveryCode,
  normalizeCode,
  otpauthUri,
  parseRecoveryCodes,
  totp,
  verifyTotp,
} from "../src/lib/totp";

let failures = 0;
let checks = 0;

function check(label: string, ok: boolean, detail?: unknown): void {
  checks += 1;
  if (ok) {
    console.log(`  PASS  ${label}`);
    return;
  }
  failures += 1;
  console.log(`  FAIL  ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
}

function section(name: string): void {
  console.log(`\n${name}`);
}

// The seed every published vector uses: the ASCII digits 0-9 twice.
const RFC_SECRET_ASCII = "12345678901234567890";
const RFC_SECRET_KEY = Buffer.from(RFC_SECRET_ASCII, "utf8");

// ---------------------------------------------------------------- RFC 4648
section("RFC 4648 · base32");
check(
  "encoding the RFC seed matches the published value",
  base32Encode(RFC_SECRET_KEY) === "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ",
  base32Encode(RFC_SECRET_KEY)
);
check("decode(encode(x)) is the identity", base32Decode(base32Encode(RFC_SECRET_KEY)).equals(RFC_SECRET_KEY));
check("round-trips every byte value", base32Decode(base32Encode(Buffer.from([...Array(256).keys()]))).equals(Buffer.from([...Array(256).keys()])));
check("tolerates lowercase, spaces and dashes", base32Decode("gezd gnbv-gy3t qojq").equals(base32Decode("GEZDGNBVGY3TQOJQ")));
check("ignores trailing padding", base32Decode("GEZDGNBVGY3TQOJQ====").equals(base32Decode("GEZDGNBVGY3TQOJQ")));
check(
  "rejects a character outside the alphabet",
  (() => {
    try {
      base32Decode("GEZD0NBV"); // '0' is not in the base32 alphabet
      return false;
    } catch {
      return true;
    }
  })()
);
const fresh = generateSecret();
check("generateSecret is 20 bytes of base32 (32 chars)", fresh.length === 32 && /^[A-Z2-7]{32}$/.test(fresh), fresh.length);
check("generateSecret is not predictable", generateSecret() !== generateSecret());

// ---------------------------------------------------------------- RFC 4226
section("RFC 4226 · HOTP vectors (6 digits)");
const HOTP_VECTORS = ["755224", "287082", "359152", "969429", "338314", "254676", "287922", "162583", "399871", "520489"];
for (let counter = 0; counter < HOTP_VECTORS.length; counter += 1) {
  const got = hotp(RFC_SECRET_KEY, counter, 6);
  check(`counter ${counter}`, got === HOTP_VECTORS[counter], got);
}

// ---------------------------------------------------------------- RFC 6238
section("RFC 6238 · TOTP vectors (SHA-1, 8 digits)");
const TOTP_VECTORS: [number, string][] = [
  [59, "94287082"],
  [1111111109, "07081804"],
  [1111111111, "14050471"],
  [1234567890, "89005924"],
  [2000000000, "69279037"],
  [20000000000, "65353130"],
];
const RFC_SECRET_B32 = base32Encode(RFC_SECRET_KEY);
for (const [seconds, expected] of TOTP_VECTORS) {
  const got = totp(RFC_SECRET_B32, seconds * 1000, { digits: 8 });
  check(`T=${seconds}`, got === expected, got);
}
check(
  "the same instant gives the last 6 digits at the default length",
  totp(RFC_SECRET_B32, 59_000) === "287082",
  totp(RFC_SECRET_B32, 59_000)
);

// ------------------------------------------------------------- verification
section("Verification behaviour");
check("accepts the code for the current instant", verifyTotp(RFC_SECRET_B32, totp(RFC_SECRET_B32, 1_700_000_000_000), { atMs: 1_700_000_000_000 }).ok);
check("accepts a code grouped as a human types it", verifyTotp(RFC_SECRET_B32, "287 082", { atMs: 59_000, digits: 6 }).ok);
check("accepts a code one step behind (slightly slow clock)", verifyTotp(RFC_SECRET_B32, totp(RFC_SECRET_B32, 29_000), { atMs: 59_000 }).ok);
check("accepts a code one step ahead (slightly fast clock)", verifyTotp(RFC_SECRET_B32, totp(RFC_SECRET_B32, 89_000), { atMs: 59_000 }).ok);
check("refuses a code two steps away", !verifyTotp(RFC_SECRET_B32, totp(RFC_SECRET_B32, 119_000), { atMs: 59_000 }).ok);
check("refuses a wrong code", !verifyTotp(RFC_SECRET_B32, "000000", { atMs: 59_000 }).ok);
check("refuses the code for a different secret", !verifyTotp(generateSecret(), totp(RFC_SECRET_B32, 59_000), { atMs: 59_000 }).ok);
check("refuses a code of the wrong length", !verifyTotp(RFC_SECRET_B32, "12345", { atMs: 59_000 }).ok);
check("refuses non-digits", !normalizeCode("12a456"));
check(
  "refuses an unusable stored secret instead of throwing",
  (() => {
    try {
      return !verifyTotp("not!!base32", "123456").ok;
    } catch {
      return false;
    }
  })()
);

section("Single-use steps (replay)");
const at = 1_700_000_000_000;
const used = verifyTotp(RFC_SECRET_B32, totp(RFC_SECRET_B32, at), { atMs: at });
check("first use succeeds and reports its step", used.ok);
const replay = verifyTotp(RFC_SECRET_B32, totp(RFC_SECRET_B32, at), { atMs: at, afterStep: used.ok ? used.step : null });
check("the same code is refused once its step has been used", !replay.ok);
const nextStep = verifyTotp(RFC_SECRET_B32, totp(RFC_SECRET_B32, at + 30_000), { atMs: at + 30_000, afterStep: used.ok ? used.step : null });
check("the next window's code still works", nextStep.ok);

// ------------------------------------------------------------------- URIs
section("Provisioning URI");
const uri = otpauthUri({ secret: RFC_SECRET_B32, account: "dj@example.com", issuer: "LetsStreamIt" });
const parsed = new URL(uri);
check("uses the otpauth://totp scheme", uri.startsWith("otpauth://totp/"), uri.slice(0, 24));
check(
  "label is issuer:account with a literal delimiter",
  parsed.pathname === `/LetsStreamIt:${encodeURIComponent("dj@example.com")}` && !parsed.pathname.includes("%3A"),
  parsed.pathname
);
check("the label decodes back to the account", decodeURIComponent(parsed.pathname.slice(1).split(":").slice(1).join(":")) === "dj@example.com", parsed.pathname);
check("carries secret, issuer, algorithm, digits and period", parsed.searchParams.get("secret") === RFC_SECRET_B32 && parsed.searchParams.get("issuer") === "LetsStreamIt" && parsed.searchParams.get("algorithm") === "SHA1" && parsed.searchParams.get("digits") === String(DEFAULT_DIGITS) && parsed.searchParams.get("period") === "30");
check("an account with + and @ survives the round trip", new URL(otpauthUri({ secret: RFC_SECRET_B32, account: "a+b@c.d", issuer: "LetsStreamIt" })).pathname.includes(encodeURIComponent("a+b@c.d")));

// --------------------------------------------------------- recovery codes
section("Recovery codes");
const codes = generateRecoveryCodes();
check("generates ten codes", codes.length === 10, codes.length);
check("each is XXXX-XXXX-XXXX from the unambiguous alphabet", codes.every((c) => /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/.test(c)), codes[0]);
check("avoids 0/O/1/I/L", codes.every((c) => !/[0O1IL]/.test(c)));
check("no duplicates in a set", new Set(codes).size === 10);
check("two sets differ", generateRecoveryCodes().join() !== codes.join());
check("hashing is stable and case/dash insensitive", hashRecoveryCode(codes[0]) === hashRecoveryCode(codes[0].toLowerCase().replace(/-/g, " ")));
check("the hash is not the code", !hashRecoveryCode(codes[0]).includes(codes[0].replace(/-/g, "")));

const stored = JSON.stringify(codes.map(hashRecoveryCode));
const first = matchRecoveryCode(stored, codes[3]);
check("a valid code matches", first.matched);
check("the spent code is removed", first.remaining.length === 9 && !first.remaining.includes(hashRecoveryCode(codes[3])));
check("spending it again fails", !matchRecoveryCode(JSON.stringify(first.remaining), codes[3]).matched);
check("a wrong code matches nothing", !matchRecoveryCode(stored, "ZZZZ-ZZZZ-ZZZZ").matched && matchRecoveryCode(stored, "ZZZZ-ZZZZ-ZZZZ").remaining.length === 10);
check("a corrupt column reads as no codes rather than throwing", parseRecoveryCodes("{not json").length === 0 && !matchRecoveryCode("{not json", codes[0]).matched);
check("null reads as no codes", parseRecoveryCodes(null).length === 0 && !matchRecoveryCode(null, codes[0]).matched);

console.log(`\n${checks} checks · ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
process.exit(failures === 0 ? 0 : 1);
