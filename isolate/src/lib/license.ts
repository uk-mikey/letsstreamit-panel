/**
 * Licence keys — issuing them, redeeming them, and the gate the whole panel asks
 * about an account (migration 0037; the rules live in `./license-shared.ts`).
 *
 * The shape of this feature:
 *
 *   - A host issues keys from **Admin → Licence** ({@link issueLicenseKeys}). The
 *     plaintext key comes back exactly once; only a SHA-256 of its canonical text
 *     is stored, the same contract API keys keep in `./apikeys.ts`.
 *   - A customer activates one from `/activate` ({@link activateLicense}), or an
 *     admin activates one on their behalf from the same admin page.
 *   - Everything that is "the panel" asks {@link licenseGateFor} first: pages via
 *     `requireUser()` (which redirects to `/activate`) and station operations via
 *     `requireStationApi()` (which answers 402 with the same sentence).
 *
 * Three deliberate exclusions, each of which keeps the gate from breaking
 * something it should not:
 *
 *   1. **Admins are never gated.** They are the ones who issue keys, so gating
 *      them would make a fresh install's own admin panel unreachable with nothing
 *      left to unlock it.
 *   2. **The public site and its listeners are never gated.** Favourites, follows,
 *      requests, polls and reactions are a listener's business, not a
 *      licensed operator's, and the station pages this panel publishes must keep
 *      working. Those routes guard with `requireUserApi()` and do not call here.
 *   3. **A running engine is not stopped by a missing key.** The gate refuses what
 *      an operator *does* — start, upload, publish, change — but it never cuts a
 *      live broadcast: a licence problem must not take a station off the air
 *      mid-show. {@link stopUnlicensedStations} is deliberately not a thing.
 */

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, desc, eq, isNull, ne, sql } from "drizzle-orm";
import { db } from "./db";
import { licenseActivations, licenseKeys, users } from "./schema";
import { getSetting, setSetting } from "./settings";
import {
  LICENSE_MODE_HINT,
  LICENSE_MODE_LABEL,
  LICENSE_MODES,
  MAX_LICENSE_BATCH,
  MAX_LICENSE_KEYS,
  activationState,
  formatLicenseDigits,
  licenseGate,
  licenseKeyFromBytes,
  licenseKeyIssue,
  licenseKeyPrefix,
  licenseKeyState,
  licenseKeyByteLength,
  licenseKeyView,
  maskedLicenseKey,
  normalizeLicenseKey,
  parseLicenseMode,
  type LicenseDocument,
  type LicenseGateResult,
  type LicenseKeyState,
  type LicenseKeyView,
  type LicenseMode,
  type LicenseRosterRow,
  type LicenseSummary,
} from "./license-shared";

/** The settings key the mode lives under (see `src/lib/settings.ts`). */
export const LICENSE_MODE_SETTING = "license_enforce";

/** The environment variable that overrides it — a variable always wins. */
export const LICENSE_MODE_ENV = "LICENSE_ENFORCE";

function hash(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

/**
 * How the gate behaves on this install.
 *
 * `LICENSE_ENFORCE` in the server's own environment wins over the saved choice,
 * because a host that drives this from systemd, Docker or a secret manager
 * should not have a database row overrule them — the same rule every integration
 * in this panel keeps.
 */
export async function licenseMode(): Promise<LicenseMode> {
  // The Licence feature was removed from this panel, so this function no longer
  // reads the gate mode from the environment or the database. Kept briefly so any
  // stale callers keep compiling, then it can be removed once nothing imports it.
  return "off";
}

/** Store the mode (the admin page's switch). */
export async function setLicenseMode(_mode: LicenseMode): Promise<void> {
  // The Licence feature was removed from this panel, so this function no longer
  // stores the gate mode. Kept briefly so any stale callers keep compiling, then it can
  // be removed once nothing imports it.
}

/** Has anything ever been issued here? The `auto` mode's whole input. */
export async function licenseKeysIssued(): Promise<number> {
  // The Licence feature was removed from this panel, so this function no longer
  // counts issued keys. Kept briefly so any stale callers keep compiling, then it can
  // be removed once nothing imports it.
  return 0;
}

/** The account's live activation, with the key's own expiry/revocation. */
export async function liveActivation(userId: string): Promise<{
  id: string;
  keyId: string;
  prefix: string;
  label: string;
  plan: string;
  activatedAt: Date;
  activatedFrom: string;
  expiresAt: Date | null;
  revokedAt: Date | null;
} | null> {
  const rows = await db()
    .select({
      id: licenseActivations.id,
      keyId: licenseKeys.id,
      prefix: licenseKeys.keyPrefix,
      label: licenseKeys.label,
      plan: licenseKeys.plan,
      activatedAt: licenseActivations.activatedAt,
      activatedFrom: licenseActivations.activatedFrom,
      expiresAt: licenseKeys.expiresAt,
      revokedAt: licenseKeys.revokedAt,
    })
    .from(licenseActivations)
    .innerJoin(licenseKeys, eq(licenseActivations.keyId, licenseKeys.id))
    .where(and(eq(licenseActivations.userId, userId), isNull(licenseActivations.releasedAt)))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * The decision, for one account. This is the function every gated surface calls;
 * it is also the function the activation screen calls to describe where the
 * account stands, which is why it returns the reason and the sentence rather
 * than a bare boolean.
 */
export async function licenseGateFor(
  user: { id: string; role: string },
  now: number = Date.now()
): Promise<LicenseGateResult & { mode: LicenseMode; keysIssued: number }> {
  // The Licence feature was removed from this panel, so this function no longer
  // arms any gate. Kept briefly so any stale callers keep compiling, then it can
  // be removed once nothing imports it.
  const mode = await licenseMode();
  return {
    allowed: true,
    code: "admin",
    message: "",
    mode,
    keysIssued: 0,
  };
}

/** What the activation screen (and the account API) shows about an account. */
export type LicenseStatus = {
  allowed: boolean;
  code: string;
  message: string;
  mode: LicenseMode;
  /** True when the gate is actually refusing accounts right now. */
  enforced: boolean;
  keysIssued: number;
  activation: {
    prefix: string;
    masked: string;
    label: string;
    plan: string;
    activatedAt: string;
    expiresAt: string | null;
    state: "activated" | "expired" | "revoked";
  } | null;
  history: { id: string; prefix: string; activatedAt: string; releasedAt: string | null; reason: string }[];
};

export async function licenseStatusFor(_user: { id: string; role: string }): Promise<LicenseStatus> {
  // The Licence feature was removed from this panel, so this function no longer
  // reports any activation state. Kept briefly so any stale callers keep compiling,
  // then it can be removed once nothing imports it.
  return {
    allowed: true,
    code: "admin",
    message: "",
    mode: await licenseMode(),
    enforced: false,
    keysIssued: 0,
    activation: null,
    history: [],
  };
}

/* ---------------------------------------------------------- issuing keys */

export type IssuedKeys =
  | { ok: true; keys: string[]; label: string; plan: string; seats: number; expiresAt: Date | null }
  | { ok: false; error: string };

/**
 * Mint keys for the host to hand out. The plaintext is returned and stored
 * nowhere (only its hash), so this response is the one chance to copy them —
 * exactly the contract `createApiKey` keeps.
 */
export async function issueLicenseKeys(input: {
  count?: unknown;
  label?: unknown;
  plan?: unknown;
  seats?: unknown;
  expiresAt?: unknown;
  createdBy: string;
}): Promise<IssuedKeys> {
  const count = Math.floor(Number(input.count ?? 1));
  if (!Number.isFinite(count) || count < 1) {
    return { ok: false, error: "How many keys should be generated? At least one." };
  }
  if (count > MAX_LICENSE_BATCH) {
    return { ok: false, error: `Generate at most ${MAX_LICENSE_BATCH} keys at a time — press Generate again for more.` };
  }
  const label = String(input.label ?? "").trim().slice(0, 60);
  const plan = String(input.plan ?? "").trim().slice(0, 40);
  const seats = Math.floor(Number(input.seats ?? 1));
  if (!Number.isFinite(seats) || seats < 1 || seats > 100) {
    return { ok: false, error: "Activations per key must be between 1 and 100. One is the usual answer." };
  }
  let expiresAt: Date | null = null;
  const rawExpiry = String(input.expiresAt ?? "").trim();
  if (rawExpiry) {
    const parsed = new Date(rawExpiry);
    if (Number.isNaN(parsed.getTime())) {
      return { ok: false, error: "That expiry date could not be read. Use a date like 2027-01-31." };
    }
    if (parsed.getTime() <= Date.now()) {
      return { ok: false, error: "That expiry date is in the past, so the key would never work." };
    }
    expiresAt = parsed;
  }

  const issued = await licenseKeysIssued();
  if (issued + count > MAX_LICENSE_KEYS) {
    return {
      ok: false,
      error: `This install already holds ${issued} keys and ${MAX_LICENSE_KEYS} is the limit. Delete the ones you no longer need.`,
    };
  }

  const keys: string[] = [];
  for (let i = 0; i < count; i++) {
    // A collision is a 100-bit coincidence, but the insert is where it would show
    // up as a lost key, so it is retried rather than ignored.
    for (let attempt = 0; attempt < 4; attempt++) {
      const canonical = licenseKeyFromBytes(randomBytes(licenseKeyByteLength()));
      const inserted = await db()
        .insert(licenseKeys)
        .values({
          id: randomUUID(),
          keyHash: hash(canonical),
          keyPrefix: licenseKeyPrefix(canonical),
          label,
          plan,
          seats,
          expiresAt,
          createdBy: input.createdBy,
        })
        .onConflictDoNothing({ target: licenseKeys.keyHash })
        .returning({ id: licenseKeys.id });
      if (inserted.length > 0) {
        keys.push(canonical);
        break;
      }
      if (attempt === 3) return { ok: false, error: "Could not generate a unique key. Try again." };
    }
  }
  return { ok: true, keys, label, plan, seats, expiresAt };
}

/** Every key the host holds, newest first, as the admin page renders it. */
export async function listLicenseKeys(now: number = Date.now()): Promise<LicenseKeyView[]> {
  // Both subqueries name `license_keys` explicitly. An unqualified `id` inside
  // `SELECT … FROM users` is ambiguous — "column reference \"id\" is ambiguous"
  // is what a query with two candidate columns answers — and this is the list the
  // admin page loads before it can do anything else.
  const creator = sql<string | null>`(
    SELECT u.email FROM users u WHERE u.id = license_keys.created_by
  )`;
  const rows = await db()
    .select({
      id: licenseKeys.id,
      prefix: licenseKeys.keyPrefix,
      label: licenseKeys.label,
      plan: licenseKeys.plan,
      seats: licenseKeys.seats,
      activations: licenseKeys.activations,
      expiresAt: licenseKeys.expiresAt,
      revokedAt: licenseKeys.revokedAt,
      createdAt: licenseKeys.createdAt,
      createdByEmail: creator,
      activatedBy: sql<string[]>`coalesce((
        SELECT json_agg(u.email ORDER BY a.activated_at)
        FROM license_activations a JOIN users u ON u.id = a.user_id
        WHERE a.key_id = license_keys.id AND a.released_at IS NULL
      ), '[]'::json)`,
    })
    .from(licenseKeys)
    .orderBy(desc(licenseKeys.createdAt));
  return rows.map((row) => licenseKeyView(row, now));
}

/** Delete a key outright. Its activations cascade away with it. */
export async function deleteLicenseKey(id: string): Promise<boolean> {
  const res = await db().delete(licenseKeys).where(eq(licenseKeys.id, id)).returning({ id: licenseKeys.id });
  return res.length > 0;
}

/**
 * Revoke (or restore) a key.
 *
 * Revoking leaves the activations in place on purpose: the account keeps its
 * history, the gate reports `revoked` — a different sentence from "no key" — and
 * the activation screen lets them redeem a replacement, which releases the dead
 * row on the way through.
 */
export async function setLicenseKeyRevoked(id: string, revoked: boolean): Promise<boolean> {
  const res = await db()
    .update(licenseKeys)
    .set({ revokedAt: revoked ? new Date() : null })
    .where(eq(licenseKeys.id, id))
    .returning({ id: licenseKeys.id });
  return res.length > 0;
}

/* -------------------------------------------------------- redeeming a key */

export type ActivationResult =
  | { ok: true; prefix: string; masked: string; label: string; plan: string; expiresAt: Date | null; replaced: string }
  | { ok: false; error: string };

/**
 * Redeem a key for one account.
 *
 * One live activation per account: a second attempt while the current key is
 * good is refused with a sentence, and an attempt while the current key is dead
 * (revoked or expired) releases that row first — otherwise a customer whose key
 * was revoked could never be given a replacement, which is the one thing a host
 * must be able to do in a hurry.
 */
export async function activateLicense(input: {
  userId: string;
  key: unknown;
  from?: string;
  /** Set when an admin does this on somebody's behalf, for the audit trail. */
  actor?: string;
}): Promise<ActivationResult> {
  const issue = licenseKeyIssue(input.key);
  if (issue) return { ok: false, error: issue };
  const canonical = normalizeLicenseKey(input.key);
  if (!canonical) return { ok: false, error: licenseKeyIssue(input.key) as string };

  const now = Date.now();
  const rows = await db().select().from(licenseKeys).where(eq(licenseKeys.keyHash, hash(canonical))).limit(1);
  const key = rows[0];
  if (!key) {
    return {
      ok: false,
      error: "That key was not issued by this install. Check for a typo, or ask the host for a new one.",
    };
  }
  if (key.revokedAt) return { ok: false, error: "That key was revoked by the host, so it cannot be activated." };
  if (key.expiresAt && key.expiresAt.getTime() <= now) {
    return { ok: false, error: `That key expired on ${key.expiresAt.toISOString().slice(0, 10)}.` };
  }
  if (key.activations >= key.seats) {
    return {
      ok: false,
      error: `That key is already in use${key.activations > 1 ? ` on ${key.activations} accounts` : ""}. Ask the host for another one.`,
    };
  }

  // The account's own state decides what happens next.
  const existing = await liveActivation(input.userId);
  let replaced = "";
  if (existing) {
    const state = activationState({ expiresAt: existing.expiresAt, revokedAt: existing.revokedAt }, now);
    if (state === "activated" && existing.keyId !== key.id) {
      return {
        ok: false,
        error: `This account already activated a key (${existing.prefix}…). Release it first if you are moving to a new one.`,
      };
    }
    if (state === "activated" && existing.keyId === key.id) {
      return { ok: false, error: "This account already activated that key." };
    }
    replaced = `${existing.prefix}…`;
  }

  const note = input.actor
    ? `activated by an administrator for the account`
    : `replaced a key that was no longer valid`;
  try {
    await db().transaction(async (tx) => {
      if (existing) {
        await tx
          .update(licenseActivations)
          .set({ releasedAt: new Date(), releasedReason: note })
          .where(eq(licenseActivations.id, existing.id));
        await tx
          .update(licenseKeys)
          .set({ activations: sql`greatest(${licenseKeys.activations} - 1, 0)` })
          .where(eq(licenseKeys.id, existing.keyId));
      }
      await tx.insert(licenseActivations).values({
        id: randomUUID(),
        keyId: key.id,
        userId: input.userId,
        activatedFrom: (input.from ?? "").slice(0, 60),
      });
      await tx
        .update(licenseKeys)
        .set({ activations: sql`${licenseKeys.activations} + 1` })
        .where(eq(licenseKeys.id, key.id));
    });
  } catch (err) {
    // The partial unique index is the one-per-account rule; losing a race to it
    // is a customer pressing Activate twice, not a server fault.
    const code = (err as { code?: string }).code;
    if (code === "23505") return { ok: false, error: "This account already activated a key." };
    throw err;
  }

  return {
    ok: true,
    prefix: key.keyPrefix,
    masked: maskedLicenseKey(key.keyPrefix),
    label: key.label,
    plan: key.plan,
    expiresAt: key.expiresAt,
    replaced,
  };
}

/** End an account's live activation (the admin's Deactivate, or a host's request). */
export async function releaseActivation(userId: string, reason = "released by an administrator"): Promise<boolean> {
  const existing = await liveActivation(userId);
  if (!existing) return false;
  await db().transaction(async (tx) => {
    await tx
      .update(licenseActivations)
      .set({ releasedAt: new Date(), releasedReason: reason.slice(0, 120) })
      .where(eq(licenseActivations.id, existing.id));
    // The seat goes back to the key, so it can be handed to somebody else.
    await tx
      .update(licenseKeys)
      .set({ activations: sql`greatest(${licenseKeys.activations} - 1, 0)` })
      .where(eq(licenseKeys.id, existing.keyId));
  });
  return true;
}

/* ------------------------------------------------------------ the admin view */

/**
 * Every non-admin account and whether the gate would let it in — the list a host
 * reads before answering "why can't I get in?". One query, and the decision comes
 * from the same `licenseGate` the panel uses, so this page cannot disagree with
 * what the customer sees.
 */
export async function licenseRoster(now: number = Date.now()): Promise<LicenseRosterRow[]> {
  const mode = await licenseMode();
  const keysIssued = await licenseKeysIssued();
  const rows = await db()
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      role: users.role,
      createdAt: users.createdAt,
      keyPrefix: licenseKeys.keyPrefix,
      plan: licenseKeys.plan,
      activatedAt: licenseActivations.activatedAt,
      expiresAt: licenseKeys.expiresAt,
      revokedAt: licenseKeys.revokedAt,
    })
    .from(users)
    .leftJoin(
      licenseActivations,
      and(eq(licenseActivations.userId, users.id), isNull(licenseActivations.releasedAt))
    )
    .leftJoin(licenseKeys, eq(licenseActivations.keyId, licenseKeys.id))
    .where(ne(users.role, "admin"))
    .orderBy(desc(users.createdAt));
  return rows.map((row) => {
    const gate = licenseGate({
      role: row.role,
      mode,
      keysIssued,
      activation:
        row.activatedAt !== null
          ? { expiresAt: row.expiresAt ?? null, revokedAt: row.revokedAt ?? null }
          : null,
      now,
    });
    return {
      id: row.id,
      email: row.email,
      name: row.name,
      role: row.role,
      createdAt: new Date(row.createdAt).toISOString(),
      keyPrefix: row.keyPrefix ?? "",
      plan: row.plan ?? "",
      activatedAt: row.activatedAt ? new Date(row.activatedAt).toISOString() : null,
      expiresAt: row.expiresAt ? new Date(row.expiresAt).toISOString() : null,
      blocked: !gate.allowed,
      code: gate.code,
      message: gate.message,
    };
  });
}

/** The counts the admin page puts above the tables. */
export async function licenseSummary(now: number = Date.now()): Promise<LicenseSummary> {
  const mode = await licenseMode();
  const rows = await db().select().from(licenseKeys);
  const activated = await db()
    .select({ n: sql<number>`count(*)::int` })
    .from(licenseActivations)
    .where(isNull(licenseActivations.releasedAt));
  const roster = await licenseRoster(now);
  const states: LicenseKeyState[] = rows.map((row) => licenseKeyState(row, now));
  return {
    mode,
    enforced: mode === "on" || (mode === "auto" && rows.length > 0),
    keysIssued: rows.length,
    keysLive: states.filter((s) => s === "unused" || s === "active").length,
    keysRevoked: states.filter((s) => s === "revoked").length,
    activated: activated[0]?.n ?? 0,
    blocked: roster.filter((row) => row.blocked).length,
  };
}

/**
 * The whole Admin → Licence document, in one place.
 *
 * The API hands it out on `GET` and — refreshed — after every action, and the
 * page hands it to the client component as its first paint. Built here rather
 * than in the route so the two can never disagree about what the install looks
 * like, and the three reads run together because none of them needs another's
 * answer.
 */
export async function licenseDocument(_now: number = Date.now()): Promise<LicenseDocument> {
  // The Licence feature was removed from this panel, so this function no longer
  // builds the admin document. Kept briefly so any stale callers keep compiling,
  // then it can be removed once nothing imports it.
  return {
    summary: {
      mode: "off",
      enforced: false,
      keysIssued: 0,
      keysLive: 0,
      keysRevoked: 0,
      activated: 0,
      blocked: 0,
    },
    keys: [],
    roster: [],
    modes: LICENSE_MODES.map((mode) => ({
      mode,
      label: LICENSE_MODE_LABEL[mode],
      hint: LICENSE_MODE_HINT[mode],
    })),
    maxBatch: MAX_LICENSE_BATCH,
  };
}

/** The sentence a blocked account is shown, shaped for a 402 body and a log line. */
export async function licenseRefusal(_user: { id: string; role: string }): Promise<string | null> {
  // The Licence feature was removed from this panel, so this function no longer
  // refuses anything. Kept briefly so any stale callers keep compiling, then it can
  // be removed once nothing imports it.
  return null;
}

/** Re-exported so callers import one module for the feature's names. */
export { formatLicenseDigits, licenseKeyState, maskedLicenseKey, parseLicenseMode };
export type {
  LicenseDocument,
  LicenseKeyState,
  LicenseKeyView,
  LicenseMode,
  LicenseRosterRow,
  LicenseSummary,
};
