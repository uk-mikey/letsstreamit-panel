/**
 * How this panel stores and enforces the optional TOTP second factor.
 *
 * `src/lib/totp.ts` is the algorithm; this is the part that touches the
 * database, the session cookie and the account record. Kept apart so the crypto
 * can be tested against the RFC vectors with no database in the way.
 *
 * The shape of the sign-in flow:
 *
 *   1. the password is checked by `/api/auth/sign-in`;
 *   2. instead of a session it issues a **challenge** — a `tokens` row with
 *      purpose `totp`, plus an httpOnly cookie holding the raw value. Nothing
 *      about the account is reachable with the challenge alone;
 *   3. `/api/auth/totp` exchanges the challenge + a valid code for a real
 *      session. A wrong code leaves the challenge alive so the user can retry,
 *      bounded by the `totp` throttle in `auth-throttle.ts`.
 *
 * A challenge is single-use, expires in minutes, and only one exists per user at
 * a time, so passwords and codes cannot be attacked in parallel.
 *
 * Env: none.
 */

import { createHash, randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { and, eq, gt, isNull } from "drizzle-orm";
import { authCookieAttributes } from "./auth";
import { db } from "./db";
import { tokens, users } from "./schema";
import {
  generateRecoveryCodes,
  generateSecret,
  hashRecoveryCode,
  matchRecoveryCode,
  otpauthUri,
  verifyTotp,
} from "./totp";

/** Shown in the authenticator app next to the account name. */
export const TOTP_ISSUER = "LetsStreamIt";
export const TOTP_CHALLENGE_COOKIE = "lss_totp";
const CHALLENGE_MINUTES = 5;

function hash(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

/* --------------------------------------------------------------------------- *
 * The pending-second-factor challenge.
 * ------------------------------------------------------------------------ */

/** Issue a challenge, invalidating any earlier one for the same account. */
export async function startTotpChallenge(userId: string): Promise<string> {
  await db().delete(tokens).where(and(eq(tokens.userId, userId), eq(tokens.purpose, "totp")));
  const raw = randomBytes(32).toString("base64url");
  await db()
    .insert(tokens)
    .values({
      userId,
      purpose: "totp",
      tokenHash: hash(raw),
      expiresAt: new Date(Date.now() + CHALLENGE_MINUTES * 60_000),
    });
  return raw;
}

export async function setTotpChallenge(raw: string): Promise<void> {
  const jar = await cookies();
  jar.set(TOTP_CHALLENGE_COOKIE, raw, { ...(await authCookieAttributes()), maxAge: CHALLENGE_MINUTES * 60 });
}

export async function clearTotpChallenge(): Promise<void> {
  const jar = await cookies();
  jar.delete(TOTP_CHALLENGE_COOKIE);
}

/** The live challenge for this browser, or null. Does not consume it. */
export async function readTotpChallenge(): Promise<{ raw: string; userId: string } | null> {
  const raw = (await cookies()).get(TOTP_CHALLENGE_COOKIE)?.value;
  if (!raw) return null;
  const rows = await db()
    .select({ userId: tokens.userId })
    .from(tokens)
    .where(
      and(
        eq(tokens.tokenHash, hash(raw)),
        eq(tokens.purpose, "totp"),
        gt(tokens.expiresAt, new Date()),
        isNull(tokens.usedAt)
      )
    )
    .limit(1);
  return rows[0] ? { raw, userId: rows[0].userId } : null;
}

/** Spend the challenge and drop any of its siblings. */
export async function completeTotpChallenge(userId: string, raw: string): Promise<void> {
  await db()
    .update(tokens)
    .set({ usedAt: new Date() })
    .where(and(eq(tokens.tokenHash, hash(raw)), isNull(tokens.usedAt)));
  await db().delete(tokens).where(and(eq(tokens.userId, userId), eq(tokens.purpose, "totp")));
}

/* --------------------------------------------------------------------------- *
 * Verifying a code.
 * ------------------------------------------------------------------------ */

export type SecondFactor = { ok: true; via: "totp" | "recovery" } | { ok: false };

/**
 * Check a six-digit code, falling back to a single-use recovery code. Both the
 * accepted TOTP step and the spent recovery code are persisted here, which is
 * what stops a code working twice.
 */
export async function verifySecondFactor(userId: string, code: string): Promise<SecondFactor> {
  const rows = await db().select().from(users).where(eq(users.id, userId)).limit(1);
  const user = rows[0];
  if (!user || !user.totpEnabled || !user.totpSecret) return { ok: false };

  const verdict = verifyTotp(user.totpSecret, String(code || ""), { afterStep: user.totpLastStep ?? null });
  if (verdict.ok) {
    await db().update(users).set({ totpLastStep: verdict.step }).where(eq(users.id, userId));
    return { ok: true, via: "totp" };
  }

  const match = matchRecoveryCode(user.totpRecoveryCodes, String(code || ""));
  if (match.matched) {
    await db()
      .update(users)
      .set({ totpRecoveryCodes: JSON.stringify(match.remaining) })
      .where(eq(users.id, userId));
    return { ok: true, via: "recovery" };
  }
  return { ok: false };
}

/* --------------------------------------------------------------------------- *
 * Account settings: set it up, turn it off.
 * ------------------------------------------------------------------------ */

export type TotpStatus = {
  enabled: boolean;
  confirmedAt: string | null;
  recoveryCodesLeft: number;
};

export async function totpStatus(userId: string): Promise<TotpStatus> {
  const rows = await db()
    .select({
      enabled: users.totpEnabled,
      confirmedAt: users.totpConfirmedAt,
      codes: users.totpRecoveryCodes,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  const row = rows[0];
  let left = 0;
  if (row?.codes) {
    try {
      const parsed = JSON.parse(row.codes);
      left = Array.isArray(parsed) ? parsed.length : 0;
    } catch {
      left = 0;
    }
  }
  return {
    enabled: Boolean(row?.enabled),
    confirmedAt: row?.confirmedAt ? row.confirmedAt.toISOString() : null,
    recoveryCodesLeft: left,
  };
}

/**
 * Generate a secret and hold it *unconfirmed*. Nothing changes about how the
 * account signs in until `confirmTotpSetup` succeeds with a code, so walking
 * away halfway cannot lock the user out. The secret is returned once, to be
 * shown as a QR/typed into an app — it is never returned again.
 */
export async function beginTotpSetup(userId: string, account: string): Promise<{ secret: string; uri: string }> {
  const secret = generateSecret();
  await db()
    .update(users)
    .set({ totpSecret: secret, totpEnabled: false, totpConfirmedAt: null, totpLastStep: null, totpRecoveryCodes: null })
    .where(eq(users.id, userId));
  return { secret, uri: otpauthUri({ secret, account, issuer: TOTP_ISSUER }) };
}

/**
 * Confirm the pending secret and switch the second factor on. The code that
 * confirms setup is burned (its step is stored), so the first thing a user sees
 * cannot also be the code that gets them in later.
 */
export async function confirmTotpSetup(
  userId: string,
  code: string
): Promise<{ ok: true; codes: string[] } | { ok: false }> {
  const rows = await db().select({ secret: users.totpSecret }).from(users).where(eq(users.id, userId)).limit(1);
  const secret = rows[0]?.secret;
  if (!secret) return { ok: false };

  const verdict = verifyTotp(secret, String(code || ""));
  if (!verdict.ok) return { ok: false };

  const codes = generateRecoveryCodes();
  await db()
    .update(users)
    .set({
      totpEnabled: true,
      totpConfirmedAt: new Date(),
      totpLastStep: verdict.step,
      totpRecoveryCodes: JSON.stringify(codes.map(hashRecoveryCode)),
    })
    .where(eq(users.id, userId));
  return { ok: true, codes };
}

export async function disableTotp(userId: string): Promise<void> {
  await db()
    .update(users)
    .set({
      totpSecret: null,
      totpEnabled: false,
      totpConfirmedAt: null,
      totpLastStep: null,
      totpRecoveryCodes: null,
    })
    .where(eq(users.id, userId));
  // A challenge issued before the change must not still buy a session.
  await db().delete(tokens).where(and(eq(tokens.userId, userId), eq(tokens.purpose, "totp")));
}
