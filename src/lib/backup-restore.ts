import fs from "node:fs";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { getPool } from "./db";
import { BACKUP_DIR } from "./backups";
export const MAX_BACKUP_BYTES = 20 * 1024 * 1024;
const EXCLUDED = new Set(["migrations", "backups"]);
const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
type Snapshot = { version: 2; createdAt: string; mediaIncluded: false; tables: Record<string, Record<string, unknown>[]> };
async function metadata(c: PoolClient) {
 const tables = (await c.query<{ table_name: string }>("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name")).rows.map((r) => r.table_name).filter((n) => !EXCLUDED.has(n));
 const columns = (await c.query<{ table_name: string; column_name: string }>("SELECT table_name,column_name FROM information_schema.columns WHERE table_schema='public' ORDER BY ordinal_position")).rows;
 const edges = (await c.query<{ child: string; parent: string }>("SELECT child.relname AS child,parent.relname AS parent FROM pg_constraint fk JOIN pg_class child ON child.oid=fk.conrelid JOIN pg_class parent ON parent.oid=fk.confrelid JOIN pg_namespace ns ON ns.oid=child.relnamespace WHERE fk.contype='f' AND ns.nspname='public'")).rows;
 const ordered: string[] = [], pending = new Set(tables);
 while (pending.size) { const ready = [...pending].filter((n) => !edges.some((e) => e.child === n && e.parent !== n && pending.has(e.parent))); if (!ready.length) throw new Error("This schema has circular foreign keys; restore is not supported."); for (const n of ready) { ordered.push(n); pending.delete(n); } }
 return { ordered, columns };
}
async function snapshot(c: PoolClient): Promise<Snapshot> {
 const { ordered } = await metadata(c); const tables: Snapshot["tables"] = {};
 for (const name of ordered) {
  const count = await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${q(name)}`);
  if (count.rows[0].n > 50000) throw new Error(`${name} exceeds the 50,000-row wizard limit. Use PostgreSQL backup tooling.`);
  tables[name] = (await c.query(`SELECT * FROM ${q(name)}`)).rows;
 }
 const doc: Snapshot = { version: 2, createdAt: new Date().toISOString(), mediaIncluded: false, tables };
 if (Buffer.byteLength(JSON.stringify(doc)) > MAX_BACKUP_BYTES) throw new Error("Snapshot exceeds the 20 MB wizard limit. Use PostgreSQL backup tooling.");
 return doc;
}
export async function createWizardBackup() {
 const c = await getPool().connect();
 try { await c.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"); const doc = await snapshot(c); await c.query("COMMIT"); return doc; }
 catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
}
export function parseBackup(input: unknown): Snapshot {
 if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid backup document.");
 const doc = input as Snapshot;
 if (doc.version !== 2 || doc.mediaIncluded !== false || !doc.tables || typeof doc.tables !== "object" || Array.isArray(doc.tables)) throw new Error("Use a version 2 database snapshot created by this wizard. Legacy version 1 exports cannot be restored here.");
 if (Buffer.byteLength(JSON.stringify(doc)) > MAX_BACKUP_BYTES) throw new Error("Backup exceeds 20 MB.");
 for (const rows of Object.values(doc.tables)) if (!Array.isArray(rows) || rows.length > 50000 || rows.some((r) => !r || typeof r !== "object" || Array.isArray(r))) throw new Error("Invalid table rows.");
 return doc;
}
export function backupDigest(doc: Snapshot) { return createHash("sha256").update(JSON.stringify(doc)).digest("hex"); }
export async function restoreWizardBackup(input: unknown, commit: boolean, confirmation?: string) {
 const doc = parseBackup(input);
 if (commit && confirmation !== "RESTORE DATABASE") throw new Error("Type RESTORE DATABASE to confirm.");
 const c = await getPool().connect();
 try {
  await c.query("BEGIN"); await c.query("SET LOCAL lock_timeout='5s'"); await c.query("SET LOCAL statement_timeout='20s'");
  await c.query("SELECT pg_advisory_xact_lock(72819344)");
  const { ordered, columns } = await metadata(c);
  if (Object.keys(doc.tables).sort().join("|") !== [...ordered].sort().join("|")) throw new Error("Backup tables differ from the installed schema. Restore with the same app schema version.");
  await c.query(`LOCK TABLE ${ordered.map(q).join(",")} IN ACCESS EXCLUSIVE MODE`);
  const running = await c.query("SELECT id FROM stations WHERE status IN ('running','starting')");
  if (running.rows.length) throw new Error("Stop all stations before rehearsing or restoring the database.");
  if (doc.tables.stations.some((s) => s.status === "running" || s.status === "starting")) throw new Error("Backup contains running stations. Create a snapshot with stations stopped.");
  const admins = doc.tables.users.filter((u) => u.role === "admin" && u.suspended === false);
  if (!admins.length) throw new Error("Backup must contain an active admin account.");
  for (const name of ordered) {
   const allowed = columns.filter((r) => r.table_name === name).map((r) => r.column_name).sort();
   for (const row of doc.tables[name]) if (Object.keys(row).sort().join("|") !== allowed.join("|")) throw new Error(`Column mismatch in ${name}.`);
  }
  let safetyFile: string | null = null;
  if (commit) { fs.mkdirSync(BACKUP_DIR, { recursive: true }); safetyFile = `pre-restore-${randomUUID()}.json`; fs.writeFileSync(path.join(/* turbopackIgnore: true */ BACKUP_DIR, safetyFile), JSON.stringify(await snapshot(c)), { mode: 0o600, flag: "wx" }); }
  for (const name of [...ordered].reverse()) await c.query(`DELETE FROM ${q(name)}`);
  for (const name of ordered) {
   // Imported auth sessions and one-time tokens must never become usable.
   if (name === "sessions" || name === "tokens") continue;
   const cols = columns.filter((r) => r.table_name === name).map((r) => r.column_name);
   const rows = doc.tables[name];
   if (rows.length) await c.query(`INSERT INTO ${q(name)} (${cols.map(q).join(",")}) SELECT ${cols.map(q).join(",")} FROM json_populate_recordset(NULL::${q(name)}, $1::json)`, [JSON.stringify(rows)]);
  }
  const counts = Object.fromEntries(ordered.map((n) => [n, n === "sessions" || n === "tokens" ? 0 : doc.tables[n].length]));
  // Verify stored row counts before commit; keys and references are enforced by PostgreSQL.
  for (const name of ordered) { const r = await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${q(name)}`); if (r.rows[0].n !== counts[name]) throw new Error(`Restored row count mismatch in ${name}.`); }
  if (commit) {
   for (const name of ordered) {
    const serials = await c.query<{ column_name: string; sequence: string | null }>("SELECT column_name,pg_get_serial_sequence($1,column_name) AS sequence FROM information_schema.columns WHERE table_schema='public' AND table_name=$2", [name, name]);
    for (const column of serials.rows) if (column.sequence) {
     // Never move a sequence backwards; sequence changes are not transactional.
     const max = await c.query<{ n: string | null }>(`SELECT max(${q(column.column_name)})::text AS n FROM ${q(name)}`);
     if (max.rows[0].n) { const current = await c.query<{ n: string }>(`SELECT last_value::text AS n FROM ${column.sequence.split(".").map(q).join(".")}`); if (BigInt(max.rows[0].n) > BigInt(current.rows[0].n)) await c.query("SELECT setval($1::regclass,$2::bigint,true)", [column.sequence, max.rows[0].n]); }
    }
   }
   await c.query("COMMIT");
  } else await c.query("ROLLBACK");
  return { verified: true, committed: commit, counts, safetyFile, digest: backupDigest(doc) };
 } catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
}
