/**
 * Media library ⇄ disk reconciliation.
 *
 * A station's media directory is not written only by this panel: files arrive
 * over the built-in FTP server, or are dropped in by hand, and files disappear
 * when someone deletes them outside the panel. The `media_files` table is what
 * the library page, playlists, search and the AutoDJ rotation engine read, so
 * the two have to be brought back into step.
 *
 * One definition, used by two callers:
 *
 *   - the media library's `GET` route, so browsing a directory that was filled
 *     by FTP shows real tracks without anyone pressing anything; and
 *   - the explicit **Rescan files** action, which additionally refreshes the
 *     AutoDJ queue so the new tracks can actually go on air.
 *
 * Server-only (`node:fs`/drizzle).
 */

import fs from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { db } from "./db";
import { mediaFiles } from "./schema";
import { mediaDir } from "./streams";
import { AUDIO_EXTENSION_SET, cleanupAbandonedUploads } from "./media-guard";

export type MediaSyncResult = {
  /** Files found on disk that were not in the library and now are. */
  added: number;
  /** Library rows whose file had vanished from disk, and were dropped. */
  removed: number;
  /** Audio-extension files present on disk after the pass. */
  scanned: number;
};

/**
 * Read the tags a dropped-in file already carries (title/artist/duration), so a
 * rescan produces a properly labelled library row rather than a bare filename.
 * Metadata is best effort: a file that cannot be parsed is still imported, with
 * its filename as the title.
 */
export async function parseTrackMeta(dest: string, fallbackName: string) {
  let title: string | null = fallbackName;
  let artist: string | null = null;
  let duration: number | null = null;
  // Track identifiers (rights reporting) and analysis (harmonic rotation). All
  // optional: a file without them still imports and plays, and "unknown" stays
  // NULL so the rights CSV can print a blank rather than a guess.
  let isrc: string | null = null;
  let bpm: number | null = null;
  let musicalKey: string | null = null;
  try {
    const mm = await import("music-metadata");
    const meta = await mm.parseFile(dest, { duration: true });
    title = meta.common.title || fallbackName;
    artist = meta.common.artist ?? null;
    duration = meta.format.duration ? Math.round(meta.format.duration) : null;
    const tagged = meta.common.isrc?.[0];
    isrc = typeof tagged === "string" && tagged.trim() ? tagged.trim().slice(0, 20) : null;
    const tempo = Number(meta.common.bpm);
    bpm = Number.isFinite(tempo) && tempo >= 20 && tempo <= 400 ? Math.round(tempo) : null;
    musicalKey = typeof meta.common.key === "string" && meta.common.key.trim() ? meta.common.key.trim().slice(0, 24) : null;
  } catch {
    /* metadata optional */
  }
  return { title, artist, duration, isrc, bpm, musicalKey };
}

/**
 * Reconcile the `media_files` table with the station's folder on disk: drop rows
 * whose file is gone, index the audio files that are not in the library yet, and
 * report what changed. Idempotent — a second pass over an unchanged folder
 * inserts and deletes nothing.
 */
export async function syncStationMediaWithDisk(stationId: string): Promise<MediaSyncResult> {
  const dir = mediaDir(stationId);
  // A crashed upload leaves a hidden .upload-*.part file in the folder; clear
  // abandoned ones during the same reconciliation pass.
  cleanupAbandonedUploads(dir);
  let entries: string[];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return { added: 0, removed: 0, scanned: 0 };
  }
  const rows = await db().select().from(mediaFiles).where(eq(mediaFiles.stationId, stationId));
  const known = new Set(rows.map((r) => r.path));

  let removed = 0;
  for (const row of rows) {
    if (!fs.existsSync(row.path)) {
      await db().delete(mediaFiles).where(eq(mediaFiles.id, row.id));
      known.delete(row.path);
      removed += 1;
    }
  }

  let added = 0;
  let scanned = 0;
  for (const name of entries) {
    const full = path.join(dir, name);
    try {
      if (!fs.statSync(full).isFile()) continue;
    } catch {
      continue;
    }
    const ext = path.extname(name).toLowerCase();
    if (!AUDIO_EXTENSION_SET.has(ext)) continue;
    scanned += 1;
    if (known.has(full)) continue;
    const fallbackName = path.basename(name, ext);
    const meta = await parseTrackMeta(full, fallbackName);
    let size: number | null = null;
    try {
      size = fs.statSync(full).size;
    } catch {
      /* ignore */
    }
    try {
      const inserted = await db()
        .insert(mediaFiles)
        .values({
          stationId,
          path: full,
          title: meta.title,
          artist: meta.artist,
          duration: meta.duration,
          sizeBytes: size,
          isrc: meta.isrc,
          bpm: meta.bpm,
          musicalKey: meta.musicalKey,
        })
        .onConflictDoNothing()
        .returning({ id: mediaFiles.id });
      known.add(full);
      if (inserted.length > 0) added += 1;
    } catch (err) {
      console.error("[media] disk sync insert failed:", (err as Error).message);
    }
  }

  return { added, removed, scanned };
}

/** A sentence describing a completed pass, for the rescan button to show. */
export function mediaSyncMessage(result: MediaSyncResult): string {
  const parts: string[] = [];
  if (result.added > 0) parts.push(`${result.added} new file${result.added === 1 ? "" : "s"}`);
  if (result.removed > 0) parts.push(`${result.removed} removed`);
  if (parts.length === 0) {
    return `No changes — ${result.scanned} file${result.scanned === 1 ? "" : "s"} already in the library.`;
  }
  return `Rescan finished: ${parts.join(", ")}. ${result.scanned} file${result.scanned === 1 ? "" : "s"} in the folder.`;
}
