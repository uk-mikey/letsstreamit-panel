/**
 * Bulk library import — bring a library in without uploading it track by track.
 *
 * The panel's portable station packages deliberately carry no media, so moving a
 * real library meant dragging files into FTP and then hoping the media sync found
 * them. This accepts the two lists stations actually have — an M3U exported from
 * another panel, player or radio automation, and a CSV/txt of paths — resolves
 * each entry against this station's media directory, indexes what is there and
 * reports what is not.
 *
 * Everything is checked before anything is written: a path outside the station's
 * own media directory is refused (this is the one place a caller supplies a
 * filesystem path), an unsupported extension is refused, and a file already in
 * the library is skipped rather than inserted twice. The dry run is the same code
 * with the writes turned off, so the preview cannot disagree with the import.
 */
import fs from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { db } from "./db";
import { mediaFiles } from "./schema";
import { AUDIO_EXTENSION_SET, MAX_UPLOAD_BYTES, extensionOf, formatBytes } from "./media-guard";
import { mediaDir } from "./streams";
import { parseTrackMeta } from "./media-sync";

export type ImportReport = {
  dryRun: boolean;
  /** Entries whose file was found and (when not a dry run) indexed. */
  imported: { path: string; title: string | null }[];
  /** Already in this station's library — matched by path or by name+size. */
  duplicates: { path: string; reason: string }[];
  /** Listed but not on disk. */
  missing: string[];
  /** Refused: outside the media directory, unsupported type, too large. */
  rejected: { entry: string; reason: string }[];
};

/** Keep the list bounded: a huge playlist is a job, not a form submission. */
export const MAX_IMPORT_ENTRIES = 5000;

/** Strip the things M3U/CSV exporters wrap around a path. */
function cleanEntry(raw: string): string {
  let line = raw.replace(/\r/g, "").trim();
  if (!line || line.startsWith("#")) return "";
  // CSV: first column, optionally quoted.
  if (line.includes(",") && !line.startsWith("/")) line = line.split(",")[0];
  line = line.replace(/^"|"$/g, "").trim();
  return line;
}

export async function importLibrary(
  stationId: string,
  input: { text: string; dryRun: boolean }
): Promise<ImportReport | { error: string }> {
  const report: ImportReport = { dryRun: input.dryRun, imported: [], duplicates: [], missing: [], rejected: [] };
  const dir = path.resolve(mediaDir(stationId));
  const entries = input.text
    .split("\n")
    .map(cleanEntry)
    .filter((line) => line.length > 0);
  if (entries.length > MAX_IMPORT_ENTRIES) {
    return { error: `That list has ${entries.length} entries; the limit is ${MAX_IMPORT_ENTRIES}. Split it up.` };
  }

  const existing = await db().select().from(mediaFiles).where(eq(mediaFiles.stationId, stationId));
  const byPath = new Set(existing.map((row) => path.resolve(row.path)));
  // "Same track, different path" is what a re-import looks like when the list
  // uses relative paths: name plus size is the cheap, honest proxy.
  const byNameSize = new Map<string, string>();
  for (const row of existing) {
    const name = path.basename(row.path).toLowerCase();
    if (row.sizeBytes) byNameSize.set(`${name}:${row.sizeBytes}`, row.path);
  }
  const seen = new Set<string>();

  for (const entry of entries) {
    const candidate = path.resolve(path.isAbsolute(entry) ? entry : path.join(dir, entry));
    // The guard that matters: never let a supplied path leave the station's own
    // directory, whether it arrived as `../` or as a symlinked absolute path.
    if (candidate !== dir && !candidate.startsWith(`${dir}${path.sep}`)) {
      report.rejected.push({ entry, reason: "outside this station's media directory" });
      continue;
    }
    if (seen.has(candidate)) {
      report.duplicates.push({ path: candidate, reason: "listed twice" });
      continue;
    }
    seen.add(candidate);
    const ext = extensionOf(candidate);
    if (!AUDIO_EXTENSION_SET.has(ext)) {
      report.rejected.push({ entry, reason: `unsupported file type "${ext || "?"}"` });
      continue;
    }
    if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) {
      report.missing.push(candidate);
      continue;
    }
    const size = fs.statSync(candidate).size;
    if (size > MAX_UPLOAD_BYTES) {
      report.rejected.push({ entry, reason: `larger than ${formatBytes(MAX_UPLOAD_BYTES)}` });
      continue;
    }
    if (byPath.has(candidate)) {
      report.duplicates.push({ path: candidate, reason: "already in the library" });
      continue;
    }
    const nameSize = `${path.basename(candidate).toLowerCase()}:${size}`;
    const same = byNameSize.get(nameSize);
    if (same) {
      report.duplicates.push({ path: candidate, reason: `same file name and size as ${same}` });
      continue;
    }

    if (input.dryRun) {
      report.imported.push({ path: candidate, title: path.basename(candidate, ext) });
      continue;
    }

    const parsed = await parseTrackMeta(candidate, path.basename(candidate, ext));
    await db().insert(mediaFiles).values({
      stationId,
      path: candidate,
      title: parsed.title,
      artist: parsed.artist,
      duration: parsed.duration,
      isrc: parsed.isrc,
      bpm: parsed.bpm,
      musicalKey: parsed.musicalKey,
      sizeBytes: size,
    });
    byPath.add(candidate);
    byNameSize.set(nameSize, candidate);
    report.imported.push({ path: candidate, title: parsed.title });
  }

  return report;
}
