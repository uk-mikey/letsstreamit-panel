import fs from "node:fs";
import path from "node:path";
import { desc, eq } from "drizzle-orm";
import { db } from "./db";
import {
  apiKeys,
  backups,
  healthEvents,
  mediaFiles,
  playlistItems,
  playlists,
  rotationRules,
  sessions,
  settings,
  shows,
  songRequests,
  spots,
  stations,
  trackHistory,
  users,
  voiceTracks,
  webhooks,
} from "./schema";
import { BASE_DIR } from "./streams";

/**
 * Backups (F19) — a JSON export of the panel's database written under
 * `<data>/backups/`. Media files stay on disk and are referenced by path, so
 * backups stay small and fast.
 */
export const BACKUP_DIR = path.join(BASE_DIR, "backups");

function dumpTables() {
  return {
    users,
    sessions,
    settings,
    stations,
    playlists,
    playlistItems,
    mediaFiles,
    trackHistory,
    webhooks,
    shows,
    songRequests,
    rotationRules,
    spots,
    voiceTracks,
    apiKeys,
    healthEvents,
  };
}

export async function createBackup(): Promise<typeof backups.$inferSelect> {
  fs.mkdirSync(BACKUP_DIR, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(BACKUP_DIR, 0o700);
  } catch {
    /* best effort */
  }
  const payload: Record<string, unknown[]> = {};
  for (const [name, table] of Object.entries(dumpTables())) {
    payload[name] = await db().select().from(table);
  }
  const body = JSON.stringify(
    { version: 1, createdAt: new Date().toISOString(), data: payload },
    null,
    2
  );
  const filename = `backup-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
  const file = path.join(BACKUP_DIR, filename);
  fs.writeFileSync(file, body, { mode: 0o600 });
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    /* filesystems without POSIX modes */
  }
  const [row] = await db()
    .insert(backups)
    .values({ filename, sizeBytes: body.length, kind: "full" })
    .returning();
  return row;
}

export async function listBackups() {
  return await db().select().from(backups).orderBy(desc(backups.createdAt)).limit(100);
}

export async function deleteBackup(id: string): Promise<boolean> {
  const rows = await db().select().from(backups).where(eq(backups.id, id)).limit(1);
  const row = rows[0];
  if (!row) return false;
  try {
    fs.unlinkSync(path.join(BACKUP_DIR, path.basename(row.filename)));
  } catch {
    /* file may already be gone */
  }
  await db().delete(backups).where(eq(backups.id, id));
  return true;
}

/** Absolute path of a backup file, rejecting anything outside the folder. */
export function backupFile(filename: string): string | null {
  const safe = path.basename(filename);
  const file = path.join(BACKUP_DIR, safe);
  return fs.existsSync(file) ? file : null;
}
