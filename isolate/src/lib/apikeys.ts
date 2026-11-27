import { createHash, randomBytes } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import { db } from "./db";
import { apiKeys, stations, users } from "./schema";
import {
  API_KEY_PREFIX,
  MAX_API_KEYS_PER_ACCOUNT,
  parseScopes,
  serializeScopes,
  type ApiScope,
} from "./api-console-shared";

/**
 * Public/reader API keys (F20).
 *
 * A key is shown once at creation (`lsi_<prefix>_<secret>`); only a SHA-256
 * hash is stored. Keys can be scoped to one station (or all of the owner's)
 * and carry the scopes in `src/lib/api-console-shared.ts` (read/ stats/
 * history/).
 *
 * Managed from the account's own console at `/dashboard/api`: this module is
 * the single place a key is minted, listed or revoked, so the console and the
 * station Integrations tab cannot disagree about what exists.
 */

const KEY_RE = /^lsi_([a-f0-9]{6})_([A-Za-z0-9_-]{24,})$/;

export type KeyPrincipal = {
  keyId: string;
  /** The six-character prefix, enough to name the key without revealing it. */
  prefix: string;
  /** The name its owner gave it, for the audit line on `/api/v1/me`. */
  name: string;
  userId: string;
  stationId: string | null;
  scopes: Set<string>;
};

/**
 * Mint a new key. Returns the plaintext key, which is the only time it exists
 * outside the caller's response — nothing here can show it again.
 *
 * Refuses past {@link MAX_API_KEYS_PER_ACCOUNT}: keys are per account, and an
 * unbounded list is a list nobody can audit.
 */
export async function createApiKey(input: {
  userId: string;
  stationId?: string | null;
  name: string;
  scopes?: unknown;
}): Promise<{ key: string; prefix: string; scopes: ApiScope[] } | { error: string }> {
  const name = (input.name || "").trim().slice(0, 60);
  if (!name) return { error: "Give the key a name so you can tell it apart later." };
  const existing = await db()
    .select({ id: apiKeys.id })
    .from(apiKeys)
    .where(eq(apiKeys.userId, input.userId));
  if (existing.length >= MAX_API_KEYS_PER_ACCOUNT) {
    return {
      error: `You already hold ${existing.length} keys. Revoke one you no longer use — ${MAX_API_KEYS_PER_ACCOUNT} is the limit.`,
    };
  }
  const scopes = parseScopes(input.scopes);
  const prefix = randomBytes(3).toString("hex");
  const secret = randomBytes(18).toString("base64url");
  const key = `${API_KEY_PREFIX}_${prefix}_${secret}`;
  const keyHash = createHash("sha256").update(key).digest("hex");
  await db().insert(apiKeys).values({
    userId: input.userId,
    stationId: input.stationId ?? null,
    name,
    keyHash,
    prefix,
    scopes: serializeScopes(scopes),
  });
  return { key, prefix, scopes };
}

/**
 * Resolve a presented API key. Returns null for missing/invalid keys, and
 * updates lastUsedAt best-effort. Accepts the key from an Authorization
 * Bearer header or an `api_key` query parameter.
 */
export async function resolveApiKey(
  headers: Headers,
  url: URL
): Promise<KeyPrincipal | null> {
  const auth = headers.get("authorization") || "";
  const bearer = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : null;
  const raw = bearer || url.searchParams.get("api_key");
  if (!raw) return null;
  const m = KEY_RE.exec(raw);
  if (!m) return null;
  const keyHash = createHash("sha256").update(raw).digest("hex");
  const rows = await db().select().from(apiKeys).where(eq(apiKeys.keyHash, keyHash)).limit(1);
  const row = rows[0];
  if (!row) return null;
  void db()
    .update(apiKeys)
    .set({ lastUsedAt: new Date() })
    .where(eq(apiKeys.id, row.id))
    .catch(() => {});
  return {
    keyId: row.id,
    prefix: row.prefix,
    name: row.name,
    userId: row.userId,
    stationId: row.stationId,
    scopes: new Set(parseScopes(row.scopes || "read")),
  };
}

/** May this key read this station? (station-scoped keys lock to one station) */
export function keyMayAccessStation(p: KeyPrincipal, station: { id: string; userId: string }): boolean {
  if (p.stationId) return p.stationId === station.id;
  return p.userId === station.userId;
}

/**
 * The stations a key can read, oldest first — the same rule the per-station
 * route enforces, applied once so a list and a detail view cannot disagree.
 */
export async function stationsForKey(p: KeyPrincipal) {
  const rows = await db()
    .select()
    .from(stations)
    .where(p.stationId ? eq(stations.id, p.stationId) : eq(stations.userId, p.userId))
    .orderBy(asc(stations.createdAt));
  // A station-scoped key whose station was deleted, or one that never belonged
  // to the account, reads as "no stations" rather than leaking somebody else's.
  return rows.filter((st) => keyMayAccessStation(p, st));
}

export async function listApiKeys(userId: string) {
  return await db()
    .select({
      id: apiKeys.id,
      name: apiKeys.name,
      prefix: apiKeys.prefix,
      stationId: apiKeys.stationId,
      stationName: stations.name,
      scopes: apiKeys.scopes,
      lastUsedAt: apiKeys.lastUsedAt,
      createdAt: apiKeys.createdAt,
    })
    .from(apiKeys)
    .leftJoin(stations, eq(apiKeys.stationId, stations.id))
    .where(eq(apiKeys.userId, userId))
    .orderBy(asc(apiKeys.createdAt));
}

export async function deleteApiKey(userId: string, id: string): Promise<boolean> {
  const res = await db()
    .delete(apiKeys)
    .where(and(eq(apiKeys.id, id), eq(apiKeys.userId, userId)))
    .returning({ id: apiKeys.id });
  return res.length > 0;
}

/** Owned stations for scoping a key (null stationId = all). */
export async function ownedStations(userId: string) {
  return await db().select().from(stations).where(eq(stations.userId, userId)).orderBy(asc(stations.createdAt));
}

/**
 * The base URL this account's tooling calls the API on. Empty means "the
 * panel's own origin" — the console resolves that with the request's host, so
 * an install that has never opened the screen behaves exactly as before.
 */
export async function getApiBaseUrl(userId: string): Promise<string> {
  const rows = await db()
    .select({ value: users.apiBaseUrl })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return rows[0]?.value ?? "";
}

/** Store the account's API base URL ("" clears it back to the panel's own). */
export async function setApiBaseUrl(userId: string, value: string): Promise<void> {
  await db().update(users).set({ apiBaseUrl: value }).where(eq(users.id, userId));
}
