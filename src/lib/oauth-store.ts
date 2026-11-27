/**
 * Social sign-in: the database half — pending authorizations, account links,
 * and the rule for turning a provider identity into a local account.
 *
 * The linking rule is the security-sensitive part of this feature, so it lives
 * in one function with the reasoning written down (see `resolveOauthUser`).
 * Everything that decides *who you are* is here; the route only moves cookies.
 *
 * Env: none (credentials are read in oauth-providers.ts).
 */

import { and, eq, gt, lt } from "drizzle-orm";
import { hashPassword } from "./auth";
import { db } from "./db";
import { oauthAccounts, oauthStates, users } from "./schema";
import {
  OAUTH_STATE_MINUTES,
  decideOauthLink,
  randomToken,
  stateHash,
  type OauthProfile,
  type ProviderId,
} from "./oauth-providers";

export type UserRow = typeof users.$inferSelect;

/* --------------------------------------------------------------------------- *
 * Pending authorizations
 * ------------------------------------------------------------------------ */

export type PendingOauth = {
  state: string;
  nonce: string;
  codeVerifier: string;
};

/**
 * Record an authorization the browser is about to start and hand back the
 * `state` that goes in the cookie.
 *
 * The verifier and nonce stay server-side: the cookie is only a lookup key, so
 * a cookie someone else can write still cannot choose its own PKCE verifier.
 * Expired rows are cleared on the way through, which is all the maintenance
 * this table needs.
 */
export async function createOauthState(
  provider: ProviderId,
  nextPath: string,
  pkce: { verifier: string }
): Promise<PendingOauth> {
  const state = randomToken(32);
  const nonce = randomToken(16);

  try {
    await db().delete(oauthStates).where(lt(oauthStates.expiresAt, new Date()));
  } catch {
    /* housekeeping only — never block a sign-in on it */
  }

  await db().insert(oauthStates).values({
    stateHash: stateHash(state),
    provider,
    codeVerifier: pkce.verifier,
    nonce,
    nextPath,
    expiresAt: new Date(Date.now() + OAUTH_STATE_MINUTES * 60_000),
  });

  return { state, nonce, codeVerifier: pkce.verifier };
}

export type ConsumedOauthState = {
  provider: ProviderId;
  codeVerifier: string;
  nonce: string;
  nextPath: string;
};

/**
 * Spend an authorization. The DELETE is the check: it only matches while the
 * row is still present and unexpired, so two callbacks racing over one state
 * cannot both come back with a result.
 */
export async function consumeOauthState(state: string): Promise<ConsumedOauthState | null> {
  const rows = await db()
    .delete(oauthStates)
    .where(and(eq(oauthStates.stateHash, stateHash(state)), gt(oauthStates.expiresAt, new Date())))
    .returning({
      provider: oauthStates.provider,
      codeVerifier: oauthStates.codeVerifier,
      nonce: oauthStates.nonce,
      nextPath: oauthStates.nextPath,
    });
  const row = rows[0];
  if (!row) return null;
  return {
    provider: row.provider as ProviderId,
    codeVerifier: row.codeVerifier,
    nonce: row.nonce,
    nextPath: row.nextPath,
  };
}

/* --------------------------------------------------------------------------- *
 * Links
 * ------------------------------------------------------------------------ */

export async function findOauthUser(
  provider: ProviderId,
  providerUserId: string
): Promise<UserRow | null> {
  const rows = await db()
    .select({ user: users })
    .from(oauthAccounts)
    .innerJoin(users, eq(oauthAccounts.userId, users.id))
    .where(
      and(eq(oauthAccounts.provider, provider), eq(oauthAccounts.providerUserId, providerUserId))
    )
    .limit(1);
  return rows[0]?.user ?? null;
}

/**
 * Point a provider identity at a local account. Upsert rather than insert: two
 * callbacks for the same identity can arrive together, and the second must
 * update the row it did not create instead of failing the sign-in.
 */
export async function linkOauthAccount(
  userId: string,
  provider: ProviderId,
  providerUserId: string,
  email: string
): Promise<void> {
  await db()
    .insert(oauthAccounts)
    .values({ userId, provider, providerUserId, email })
    .onConflictDoUpdate({
      target: [oauthAccounts.provider, oauthAccounts.providerUserId],
      set: { userId, email, lastLoginAt: new Date() },
    });
}

export async function touchOauthLogin(provider: ProviderId, providerUserId: string): Promise<void> {
  await db()
    .update(oauthAccounts)
    .set({ lastLoginAt: new Date() })
    .where(
      and(eq(oauthAccounts.provider, provider), eq(oauthAccounts.providerUserId, providerUserId))
    );
}

/* --------------------------------------------------------------------------- *
 * Identity -> account
 * ------------------------------------------------------------------------ */

export type OauthResolution =
  | { kind: "signed-in"; user: UserRow; created: boolean }
  | { kind: "error"; code: "no_email" | "email_taken" | "suspended" | "failed" };

/**
 * Resolve a provider identity to a local account, following the policy table in
 * `decideOauthLink` (which is where the reasoning lives).
 *
 * The lookups are read-only: nothing is written until the decision says it
 * should be, so a refused sign-in leaves the database exactly as it found it.
 * Creating an account is the only case that can lose a race, and it re-reads and
 * re-decides rather than assuming its own insert won.
 */
export async function resolveOauthUser(
  provider: ProviderId,
  profile: OauthProfile
): Promise<OauthResolution> {
  const linked = await findOauthUser(provider, profile.providerUserId);
  // A known link is decisive and needs no email lookup.
  const existing =
    linked || !profile.email
      ? null
      : ((await db().select().from(users).where(eq(users.email, profile.email)).limit(1))[0] ?? null);

  const decision = decideOauthLink({
    linked: linked ? { suspended: linked.suspended } : null,
    email: profile.email,
    emailVerified: profile.emailVerified,
    existing: existing ? { suspended: existing.suspended } : null,
  });

  if (decision.action === "refuse") return { kind: "error", code: decision.code };

  if (decision.action === "use-linked" && linked) {
    await touchOauthLogin(provider, profile.providerUserId);
    return { kind: "signed-in", user: linked, created: false };
  }

  if (decision.action === "link-existing" && existing) {
    await linkOauthAccount(existing.id, provider, profile.providerUserId, profile.email);
    return { kind: "signed-in", user: existing, created: false };
  }

  const name = profile.name.slice(0, 80) || profile.email.split("@")[0];
  const inserted = await db()
    .insert(users)
    .values({
      email: profile.email,
      name,
      // A hash of random bytes: bcrypt never matches it, so this account has no
      // password at all until "forgot password" sets one.
      passwordHash: await hashPassword(randomToken(32)),
      emailVerified: profile.emailVerified,
    })
    .onConflictDoNothing({ target: users.email })
    .returning();

  let user = inserted[0];
  if (!user) {
    // Somebody took the address between the lookup and the insert. Everything
    // is re-checked against the row that won — including the verified-address
    // rule, which is the whole point of not simply adopting it.
    const winner = (
      await db().select().from(users).where(eq(users.email, profile.email)).limit(1)
    )[0];
    const recheck = decideOauthLink({
      linked: null,
      email: profile.email,
      emailVerified: profile.emailVerified,
      existing: winner ? { suspended: winner.suspended } : null,
    });
    if (recheck.action === "refuse") return { kind: "error", code: recheck.code };
    if (!winner) return { kind: "error", code: "failed" };
    user = winner;
  }

  await linkOauthAccount(user.id, provider, profile.providerUserId, profile.email);
  return { kind: "signed-in", user, created: inserted.length > 0 };
}
