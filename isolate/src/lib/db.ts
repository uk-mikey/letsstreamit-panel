import { drizzle } from "drizzle-orm/node-postgres";
import { Client, Pool } from "pg";
import * as schema from "./schema";

const DEFAULT_URL = "postgres://app@127.0.0.1:5432/letsstreamit";

const globalForDb = globalThis as unknown as { __lsiPool?: Pool };

function createPool(): Pool {
  return new Pool({
    connectionString: process.env.DATABASE_URL || DEFAULT_URL,
    max: 10,
    idleTimeoutMillis: 30_000,
    // Never wait forever on a broken database. Without these, an unreachable
    // host that drops packets (or a wedged query) leaves every pool checkout
    // pending indefinitely and requests such as sign-in never respond — the
    // UI then sits on "Signing in…" forever. Fail fast instead so routes can
    // answer with a clear error.
    connectionTimeoutMillis: 10_000,
    statement_timeout: 20_000,
    idle_in_transaction_session_timeout: 10_000,
  });
}

export function getPool(): Pool {
  if (!globalForDb.__lsiPool) globalForDb.__lsiPool = createPool();
  return globalForDb.__lsiPool;
}

export function db() {
  return drizzle(getPool(), { schema });
}

export type DB = ReturnType<typeof db>;

/** The database URL in use (env override, else the local default). */
export function databaseUrl(): string {
  return process.env.DATABASE_URL || DEFAULT_URL;
}

/** Database name inside a URL ("" when it cannot be determined). */
export function databaseName(url: string): string {
  try {
    return decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
  } catch {
    // pg also accepts keyword/value strings: "host=… dbname=…".
    const m = /(?:^|\s)dbname=('([^']*)'|[^\s]+)/.exec(url);
    return m ? m[2] ?? m[1] : "";
  }
}

/** True when any error in the chain carries the given Postgres SQLSTATE. */
export function hasSqlState(err: unknown, state: string): boolean {
  let current: unknown = err;
  for (let depth = 0; depth < 6 && current; depth++) {
    const e = current as { code?: unknown; cause?: unknown };
    if (e.code === state) return true;
    current = e.cause;
  }
  return false;
}

export type EnsureDatabaseResult = { ok: boolean; created: boolean; reason?: string };

/**
 * Create the configured database when it is missing (SQLSTATE 3D000), briefly
 * connecting to a maintenance database on the same server. Never throws:
 * callers pair `reason` with the original error so the setup page shows the
 * exact next step instead of a bare "database does not exist".
 */
export async function ensureDatabaseExists(url: string = databaseUrl()): Promise<EnsureDatabaseResult> {
  const name = databaseName(url);
  if (!name) {
    return { ok: false, created: false, reason: "DATABASE_URL has no database name" };
  }

  let lastReason = "could not connect to a maintenance database";
  for (const maintenance of ["postgres", "template1"]) {
    let maintenanceUrl: string;
    try {
      const u = new URL(url);
      u.pathname = "/" + maintenance;
      maintenanceUrl = u.toString();
    } catch {
      return {
        ok: false,
        created: false,
        reason: "DATABASE_URL is not a postgres:// URL (auto-create supports URL-style connections only)",
      };
    }
    const client = new Client({ connectionString: maintenanceUrl, connectionTimeoutMillis: 10_000 });
    let connected = false;
    try {
      await client.connect();
      connected = true;
      const found = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [name]);
      if ((found.rowCount ?? 0) > 0) return { ok: true, created: false };
      await client.query(`CREATE DATABASE "${name.replace(/"/g, '""')}"`);
      return { ok: true, created: true };
    } catch (err) {
      lastReason = err instanceof Error ? err.message : String(err);
      // A reachable maintenance server means the failure is real (e.g. the
      // role lacks CREATEDB) — a different maintenance database won't help.
      if (connected) break;
    } finally {
      await client.end().catch(() => {});
    }
  }
  return { ok: false, created: false, reason: lastReason };
}
