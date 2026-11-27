/**
 * Listener mix uploads for a station's DJ website (migration 0019).
 *
 * The section is a *public* upload endpoint behind a sign-in, which is the risky
 * combination, so the guard is the feature:
 *
 *   * the extension has to be audio, and the file has to actually be that audio
 *     (the same magic-byte check the media library uses, `checkAudioContent`);
 *   * one file may not exceed `MAX_DOWNLOAD_BYTES`, and the station's own budget
 *     still applies — the write is refused when the quota or the free-space
 *     floor says no, before a byte is stored;
 *   * one account may hold `MAX_DOWNLOADS_PER_USER` uploads per station and the
 *     section `MAX_DOWNLOADS_PER_STATION`, so the endpoint cannot be used to
 *     fill the disk one signup at a time;
 *   * the owner moderates by *hiding*, not deleting, so a mistake is reversible
 *     and the uploader stays visible.
 *
 * Files live in `<station>/downloads` and are only ever streamed back through
 * /api/stations/<id>/downloads/<id>/file — the data directory is never served
 * directly, so `status` is the only thing standing between a hidden mix and a
 * listener.
 */
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { and, count, desc, eq, sql, type SQL } from "drizzle-orm";
import { db } from "./db";
import { stationDownloads } from "./schema";
import { stationDir } from "./streams";
import {
  AUDIO_EXTENSION_SET,
  checkAudioContent,
  extensionOf,
  formatBytes,
  mediaBudget,
} from "./media-guard";
import {
  MAX_DOWNLOAD_BYTES,
  MAX_DOWNLOAD_DESC,
  MAX_DOWNLOAD_TITLE,
  MAX_DOWNLOADS_PER_STATION,
  MAX_DOWNLOADS_PER_USER,
  cleanText,
  downloadFileName,
} from "./site-shared";

export type DownloadRow = typeof stationDownloads.$inferSelect;

/** What the site and the moderation tab render (dates as ISO strings). */
export type DownloadView = {
  id: string;
  title: string;
  description: string;
  uploaderName: string;
  fileName: string;
  sizeBytes: number;
  sizeLabel: string;
  status: string;
  downloadCount: number;
  createdAt: string;
  /** Panel-owned streaming URL (never the file path). */
  url: string;
};

export function downloadsDir(stationId: string): string {
  const dir = path.join(stationDir(stationId), "downloads");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function toDownloadView(row: DownloadRow): DownloadView {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    uploaderName: row.uploaderName || "Anonymous",
    fileName: row.fileName,
    sizeBytes: row.sizeBytes,
    sizeLabel: formatBytes(row.sizeBytes),
    status: row.status,
    downloadCount: row.downloads,
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
    url: `/api/stations/${row.stationId}/downloads/${row.id}/file`,
  };
}

/** Newest first. `owner` includes hidden rows (the moderation list). */
export async function listDownloads(
  stationId: string,
  opts: { owner?: boolean; limit?: number } = {}
): Promise<DownloadRow[]> {
  const query = db()
    .select()
    .from(stationDownloads)
    .where(
      opts.owner
        ? eq(stationDownloads.stationId, stationId)
        : and(eq(stationDownloads.stationId, stationId), eq(stationDownloads.status, "visible"))
    )
    .orderBy(desc(stationDownloads.createdAt))
    .limit(Math.min(Math.max(opts.limit ?? 100, 1), 200));
  return query;
}

export async function getDownload(id: string): Promise<DownloadRow | null> {
  const rows = await db()
    .select()
    .from(stationDownloads)
    .where(eq(stationDownloads.id, id))
    .limit(1);
  return rows[0] ?? null;
}

async function countRows(where: SQL | undefined): Promise<number> {
  const rows = await db().select({ n: count() }).from(stationDownloads).where(where);
  return Number(rows[0]?.n ?? 0);
}

export async function uploadsByUser(stationId: string, userId: string): Promise<number> {
  return countRows(and(eq(stationDownloads.stationId, stationId), eq(stationDownloads.userId, userId)));
}

export async function uploadsForStation(stationId: string): Promise<number> {
  return countRows(eq(stationDownloads.stationId, stationId));
}

export type WriteVerdict = { ok: true } | { ok: false; error: string; status: number };

/**
 * May this upload be stored? Called with the file's *head* (not the whole body)
 * so a bad file is refused before it is buffered, and with the declared size so
 * an over-sized one never reaches the disk.
 */
export async function checkDownloadUpload(opts: {
  stationId: string;
  userId: string | null;
  fileName: string;
  sizeBytes: number;
  head: Uint8Array;
  /** The station's own disk allocation, when the caller has the row. */
  diskQuotaMb?: number | null;
}): Promise<WriteVerdict> {
  const ext = extensionOf(opts.fileName);
  if (!AUDIO_EXTENSION_SET.has(ext)) {
    return {
      ok: false,
      status: 400,
      error: `Mixes must be an audio file — ${[...AUDIO_EXTENSION_SET].join(", ")}.`,
    };
  }
  if (opts.sizeBytes <= 0) return { ok: false, status: 400, error: "That file is empty." };
  if (opts.sizeBytes > MAX_DOWNLOAD_BYTES) {
    return {
      ok: false,
      status: 413,
      error: `Mixes are limited to ${formatBytes(MAX_DOWNLOAD_BYTES)} (that file is ${formatBytes(opts.sizeBytes)}).`,
    };
  }

  const content = checkAudioContent(opts.fileName, opts.head);
  if (!content.ok) return { ok: false, status: 400, error: content.error };

  if (opts.userId) {
    const mine = await uploadsByUser(opts.stationId, opts.userId);
    if (mine >= MAX_DOWNLOADS_PER_USER) {
      return {
        ok: false,
        status: 429,
        error: `You already have ${MAX_DOWNLOADS_PER_USER} mixes here — ask the station to clear one before uploading another.`,
      };
    }
  }
  const total = await uploadsForStation(opts.stationId);
  if (total >= MAX_DOWNLOADS_PER_STATION) {
    return { ok: false, status: 400, error: "This station's downloads section is full." };
  }

  const budget = await mediaBudget(downloadsDir(opts.stationId), opts.diskQuotaMb);
  if (opts.sizeBytes > budget.maxBytes) {
    // Name the limit that actually stopped it: the station's quota (413) or the
    // volume's free-space floor (507), exactly as the media library does.
    const quotaLeft = Math.max(0, budget.quotaBytes - budget.usedBytes);
    return {
      ok: false,
      status: quotaLeft <= budget.maxBytes ? 413 : 507,
      error:
        `No room for that upload: ${formatBytes(budget.usedBytes)} of ${formatBytes(budget.quotaBytes)} used` +
        `, ${formatBytes(budget.freeBytes ?? 0)} free on disk. Delete some mixes or raise the station's quota.`,
    };
  }
  return { ok: true };
}

export type SaveUploadInput = {
  stationId: string;
  userId: string | null;
  uploaderName: string;
  title: string;
  description: string;
  fileName: string;
  /** The file's head, for the content check. */
  head: Uint8Array;
  /** The full body, written to disk only after every check passes. */
  body: Buffer;
  /** The station's own disk allocation, when the caller has the row. */
  diskQuotaMb?: number | null;
};

/**
 * Store a mix: checks first, then one write, then the row. A failure after the
 * write deletes the file again, so a refused upload never leaves a stray copy on
 * disk.
 */
export async function saveUpload(
  input: SaveUploadInput
): Promise<{ ok: true; row: DownloadRow } | { ok: false; error: string; status: number }> {
  const title = cleanText(input.title, MAX_DOWNLOAD_TITLE);
  if (!title) return { ok: false, status: 400, error: "Give your mix a title." };

  const verdict = await checkDownloadUpload({
    stationId: input.stationId,
    userId: input.userId,
    fileName: input.fileName,
    sizeBytes: input.body.length,
    head: input.head,
    diskQuotaMb: input.diskQuotaMb,
  });
  if (!verdict.ok) return verdict;

  const dir = downloadsDir(input.stationId);
  const ext = extensionOf(input.fileName);
  const stored = `${randomUUID()}${ext}`;
  const filePath = path.join(dir, stored);

  try {
    fs.writeFileSync(filePath, input.body);
  } catch (err) {
    console.error("[downloads] write failed:", err);
    return { ok: false, status: 500, error: "Could not store that file." };
  }

  try {
    const [row] = await db()
      .insert(stationDownloads)
      .values({
        stationId: input.stationId,
        userId: input.userId,
        uploaderName: cleanText(input.uploaderName, 60),
        title,
        description: cleanText(input.description, MAX_DOWNLOAD_DESC),
        filePath,
        fileName: downloadFileName(title, input.fileName),
        sizeBytes: input.body.length,
        status: "visible",
      })
      .returning();
    return { ok: true, row };
  } catch (err) {
    console.error("[downloads] insert failed:", err);
    try {
      fs.rmSync(filePath, { force: true });
    } catch {
      /* best effort */
    }
    return { ok: false, status: 500, error: "Could not save that upload." };
  }
}

/** Owner moderation: hide or restore a mix. */
export async function setDownloadStatus(
  stationId: string,
  id: string,
  status: "visible" | "hidden"
): Promise<boolean> {
  const rows = await db()
    .update(stationDownloads)
    .set({ status })
    .where(and(eq(stationDownloads.id, id), eq(stationDownloads.stationId, stationId)))
    .returning({ id: stationDownloads.id });
  return rows.length > 0;
}

/** Owner moderation: remove a mix and its file. */
export async function deleteDownload(stationId: string, id: string): Promise<boolean> {
  const rows = await db()
    .delete(stationDownloads)
    .where(and(eq(stationDownloads.id, id), eq(stationDownloads.stationId, stationId)))
    .returning({ filePath: stationDownloads.filePath });
  const row = rows[0];
  if (!row) return false;
  try {
    fs.rmSync(row.filePath, { force: true });
  } catch {
    /* the row is gone; a stray file is not worth a 500 */
  }
  return true;
}

/** Count a download for the dashboard's numbers (best effort, never blocks). */
export async function bumpDownloadCount(id: string): Promise<void> {
  try {
    await db()
      .update(stationDownloads)
      .set({ downloads: sql`${stationDownloads.downloads} + 1` })
      .where(eq(stationDownloads.id, id));
  } catch (err) {
    console.error("[downloads] count failed:", err);
  }
}
