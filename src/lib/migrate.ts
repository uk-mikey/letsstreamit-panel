import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { db, getPool, hasSqlState } from "./db";

/**
 * Applies SQL migration files from ./drizzle in order.
 * Tracks applied files in the `migrations` table so this is safe to call
 * on every server boot (instrumentation) and before any DB access.
 *
 * Tolerant of databases whose schema already exists (e.g. created by an
 * earlier version of the app): a migration that fails because its objects
 * already exist is recorded as applied instead of crashing the app.
 */

const ALREADY_EXISTS_CODES = new Set([
  "42P07", // duplicate_table
  "42710", // duplicate_object
  "42701", // duplicate_column
  "42P06", // duplicate_schema
  "23505", // unique_violation (e.g. re-inserting a tracked row)
]);

/** `undefined_relation` — the tracking table is not visible (yet). */
const MISSING_TABLE = "42P01";

/**
 * An arbitrary constant for `pg_advisory_lock`, so two server instances (or
 * two requests in one instance) never run the same migration file at once,
 * which used to leave a first boot recording files it had not actually
 * applied. The value is arbitrary; it only has to be unique to this app.
 */
const MIGRATION_LOCK = 0x4c5349; // "LSI"

/** How long a boot waits for another instance's migration run. */
const LOCK_WAIT_MS = 30_000;

/**
 * Run `work` while holding a session-level advisory lock. The lock lives on
 * its own connection: it excludes other processes, while the migrations
 * themselves still go through the pool.
 *
 * The lock is polled with `pg_try_advisory_lock` rather than waited on with
 * `pg_advisory_lock`, because a blocking wait would be cut short by the
 * pool's 20s `statement_timeout`. A wait that runs out proceeds anyway —
 * migrations are idempotent and tolerate a schema another instance already
 * created, so this is never worth hanging a boot over.
 */
async function withLock<T>(work: () => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  let held = false;
  try {
    const deadline = Date.now() + LOCK_WAIT_MS;
    while (!held) {
      const { rows } = await client.query<{ ok: boolean }>(
        "SELECT pg_try_advisory_lock($1) AS ok",
        [MIGRATION_LOCK]
      );
      held = rows[0]?.ok === true;
      if (held || Date.now() > deadline) break;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    return await work();
  } finally {
    // Best effort: a connection that already died released the lock with it.
    if (held) {
      await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK]).catch(() => {});
    }
    client.release();
  }
}

/**
 * Create the tracking table and wait for it.
 *
 * This used to be fire-and-forget: the `SELECT file FROM migrations` that
 * follows then raced the `CREATE TABLE`, so a brand-new database answered the
 * setup page with `42P01 relation "migrations" does not exist` even though the
 * table was created a moment later — and no migration ever ran.
 */
async function ensureTrackingTable(): Promise<void> {
  try {
    await db().execute(sql`
      CREATE TABLE IF NOT EXISTS migrations (
        id serial PRIMARY KEY,
        file text NOT NULL UNIQUE,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);
  } catch (err) {
    // Another instance creating the same table at this instant: it exists,
    // which is all this function promises.
    if (!hasSqlState(err, "42P07") && !hasSqlState(err, "23505")) throw err;
  }
}

/**
 * The migration files already recorded, waiting out a tracking table that a
 * concurrent boot created but has not committed yet. A genuine "no such table"
 * (no permission to create it, or a database that vanished) still surfaces.
 */
async function appliedFiles(): Promise<Set<string>> {
  for (let attempt = 0; ; attempt++) {
    try {
      const rows = await db().execute<{ file: string }>(
        sql`SELECT file FROM migrations`
      );
      return new Set(rows.rows.map((r) => r.file));
    } catch (err) {
      if (!hasSqlState(err, MISSING_TABLE) || attempt >= 3) throw err;
      await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1)));
      await ensureTrackingTable();
    }
  }
}

async function migrate(): Promise<void> {
  const dir = path.join(process.cwd(), "drizzle");

  let files: string[] = [];
  try {
    files = readdirSync(dir)
      .filter((f) => f.endsWith(".sql"))
      .sort();
  } catch {
    return; // no migrations shipped
  }
  if (files.length === 0) return;

  await ensureTrackingTable();

  const applied = await appliedFiles();

  for (const file of files) {
    if (applied.has(file)) continue;
    const statement = readFileSync(path.join(dir, file), "utf8");
    try {
      // Single implicit transaction: postgres simple-query protocol runs the
      // whole file atomically per query() call.
      await db().execute(sql.raw(statement));
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (!code || !ALREADY_EXISTS_CODES.has(code)) throw err;
      // Schema already present from a previous install — treat as applied.
    }
    await db().execute(
      sql`INSERT INTO migrations (file) VALUES (${file}) ON CONFLICT (file) DO NOTHING`
    );
  }
}

let inflight: Promise<void> | null = null;

/**
 * Migrate once per process, no matter how many callers ask at the same time
 * (instrumentation plus the first request, typically), and once across
 * processes via the advisory lock. A failure clears the promise so the next
 * request retries instead of caching the error forever.
 */
export function ensureMigrations(): Promise<void> {
  if (!inflight) {
    inflight = withLock(migrate).finally(() => {
      inflight = null;
    });
  }
  return inflight;
}
