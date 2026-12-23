/**
 * Media upload guard — what may enter a station's media library, and how much.
 *
 * Uploads go wrong in two ways, and both end the same way (a full disk, or a
 * library full of files that are not what they claim to be):
 *
 *   1. **Size.** A file is the cheapest way to fill the volume the panel lives
 *      on, so every write into the media directory is bounded three times over:
 *      a per-file cap, a per-station quota, and a floor of free space that must
 *      remain on the volume.
 *   2. **Content.** An extension is a claim, not a fact. {@link sniffAudio}
 *      reads the container's magic bytes, so `track.mp3` has to actually be
 *      audio before it is stored, indexed and rotated by AutoDJ.
 *
 * Dependency-free (`node:fs` only) and server-only, so the HTTP upload route and
 * the built-in FTP server share exactly one definition of every limit instead of
 * drifting apart.
 *
 * Env: MEDIA_QUOTA_MB (the budget for stations that have no allocation of their
 * own, overriding the admin setting)
 */

import fs from "node:fs";
import path from "node:path";
import { getSetting } from "./settings";
import { DEFAULT_DISK_MB, MAX_DISK_MB, MIN_DISK_MB } from "./station-limits";

const MB = 1024 * 1024;

/* ---------------------------------------------------------------------------
 * What is audio, and what is it really?
 * ------------------------------------------------------------------------ */

export type AudioFormat = "mp3" | "ogg" | "flac" | "wav" | "m4a" | "aac";

/** The library's audio extensions — one list for HTTP and FTP uploads. */
export const AUDIO_EXTENSIONS = [".mp3", ".ogg", ".opus", ".flac", ".m4a", ".aac", ".wav"] as const;

/** Set form of the same list, for `has()` checks on arbitrary strings. */
export const AUDIO_EXTENSION_SET: ReadonlySet<string> = new Set<string>(AUDIO_EXTENSIONS);

/**
 * Container contents each extension may hold. Ogg/Vorbis and Ogg/Opus are the
 * same container, and an `.m4a` may legitimately be AAC in either a raw ADTS
 * stream or an MP4 container, so those pairs accept each other.
 */
const ACCEPTED: Record<string, readonly AudioFormat[]> = {
  ".mp3": ["mp3"],
  ".ogg": ["ogg"],
  ".opus": ["ogg"],
  ".flac": ["flac"],
  ".wav": ["wav"],
  ".m4a": ["m4a", "aac"],
  ".aac": ["aac", "m4a"],
};

/** Bytes any detector needs before its answer means anything. */
export const SNIFF_BYTES = 12;

function tag(bytes: Uint8Array, at: number, text: string): boolean {
  if (bytes.length < at + text.length) return false;
  for (let i = 0; i < text.length; i += 1) {
    if (bytes[at + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

/**
 * Identify the container from its leading bytes, or null when it is not
 * recognisable (an unrecognisable file is never accepted for an audio name).
 *
 * The check is deliberately container-level: an MP4 that turns out to hold video
 * still reads as `m4a`, because telling audio and video apart means walking the
 * `moov` box, which is not present in a 64-byte head. Judging the container
 * catches the cases that matter — text, HTML, images and archives renamed to
 * `.mp3` — without guessing from a partial buffer.
 */
export function sniffAudio(bytes: Uint8Array): AudioFormat | null {
  if (bytes.length < 4) return null;

  if (tag(bytes, 0, "fLaC")) return "flac";
  if (tag(bytes, 0, "OggS")) return "ogg";
  if (tag(bytes, 0, "RIFF") && tag(bytes, 8, "WAVE")) return "wav";
  if (tag(bytes, 0, "RF64") && tag(bytes, 8, "WAVE")) return "wav";
  // ISO base media file format (MP4/M4A/M4B) or a bare `ftyp` brand.
  if (tag(bytes, 4, "ftyp")) return "m4a";
  // ID3v2 tag: the audio frames follow it.
  if (tag(bytes, 0, "ID3")) return "mp3";

  // Raw MPEG audio vs. raw AAC (ADTS) — both start with an 11-bit sync word.
  if (bytes.length >= 3 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) {
    const layer = (bytes[1] >> 1) & 0x03; // 0 is reserved in MPEG audio = ADTS
    const bitrate = (bytes[2] >> 4) & 0x0f;
    const sampleRate = (bytes[2] >> 2) & 0x03;
    if (layer === 0) return "aac";
    if (bitrate !== 0x0f && bitrate !== 0 && sampleRate !== 3) return "mp3";
  }

  return null;
}

export type ContentVerdict = { ok: true; format: AudioFormat | null } | { ok: false; error: string };

/**
 * Does the file's content match what its extension claims?
 *
 * Non-audio names are not judged (`format: null`) — the caller decides whether
 * that extension may be stored at all. An audio name has to match, and the error
 * says what was found instead so the operator can see it is not their encoder.
 */
export function checkAudioContent(fileName: string, head: Uint8Array): ContentVerdict {
  const ext = extensionOf(fileName);
  const accepted = ACCEPTED[ext];
  if (!accepted) return { ok: true, format: null };

  const format = sniffAudio(head);
  if (format && accepted.includes(format)) return { ok: true, format };

  const found = format === null ? "no recognisable audio header" : describe(format);
  return {
    ok: false,
    error: `${fileName} is not a valid ${ext} file (${found}) — rename it or convert it first.`,
  };
}

function describe(format: AudioFormat): string {
  switch (format) {
    case "mp3":
      return "it looks like MP3";
    case "ogg":
      return "it looks like Ogg";
    case "flac":
      return "it looks like FLAC";
    case "wav":
      return "it looks like WAV";
    case "m4a":
      return "it looks like an MP4/M4A container";
    case "aac":
      return "it looks like AAC";
  }
}

export function extensionOf(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  return dot <= 0 ? "" : fileName.slice(dot).toLowerCase();
}

/* ---------------------------------------------------------------------------
 * How much may be written?
 * ------------------------------------------------------------------------ */

/** Per-file cap; the same value bounds an HTTP upload and an FTP transfer. */
export const MAX_UPLOAD_BYTES = 1024 * MB;

/** Prefix and suffix of the temp file a streaming web upload writes. */
export const UPLOAD_TEMP_PREFIX = ".upload-";
export const UPLOAD_TEMP_SUFFIX = ".part";

/** True for the hidden `.upload-*.part` temp files the upload route creates. */
export function isUploadTempName(name: string): boolean {
  const base = path.basename(name);
  return base.startsWith(UPLOAD_TEMP_PREFIX) && base.endsWith(UPLOAD_TEMP_SUFFIX);
}

/**
 * Temp files with an upload still in progress in this process. Kept on
 * globalThis so the route handler and the scheduler's bundled copy share one set.
 */
type ActiveUploadParts = { __lsiActiveUploadParts?: Set<string> };

function activeUploadParts(): Set<string> {
  const g = globalThis as unknown as ActiveUploadParts;
  if (!g.__lsiActiveUploadParts) g.__lsiActiveUploadParts = new Set<string>();
  return g.__lsiActiveUploadParts;
}

export function markUploadTempActive(filePath: string): void {
  activeUploadParts().add(path.resolve(filePath));
}

export function unmarkUploadTempActive(filePath: string): void {
  activeUploadParts().delete(path.resolve(filePath));
}

export function uploadTempIsActive(filePath: string): boolean {
  return activeUploadParts().has(path.resolve(filePath));
}

/**
 * The server-wide budget, used by every station that has no allocation of its
 * own. The band is the same one a per-station allocation is clamped to
 * (src/lib/station-limits.ts), so the two cannot disagree about what "64 MB"
 * and "1 TB" mean.
 */
export const DEFAULT_QUOTA_MB = DEFAULT_DISK_MB;
export const MIN_QUOTA_MB = MIN_DISK_MB;
export const MAX_QUOTA_MB = MAX_DISK_MB;

/** Free space that must stay on the volume after a write. */
export const MIN_FREE_BYTES = 256 * MB;

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 4) return `${(bytes / 1024 ** 4).toFixed(2)} TB`;
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= MB) return `${(bytes / MB).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${Math.max(0, Math.round(bytes))} B`;
}

/** Clamp an operator-supplied MB value into the allowed band. */
export function clampQuotaMb(value: unknown): number {
  const mb = Math.floor(Number(value));
  if (!Number.isFinite(mb) || mb <= 0) return DEFAULT_QUOTA_MB;
  return Math.min(Math.max(mb, MIN_QUOTA_MB), MAX_QUOTA_MB);
}

/**
 * The server-wide budget: `MEDIA_QUOTA_MB` wins, then the admin setting.
 *
 * This is the fallback, not the answer for a given station — `stationQuotaBytes`
 * is what an upload is actually checked against, because a station may carry an
 * allocation of its own from the create form.
 */
export async function mediaQuotaBytes(): Promise<number> {
  const env = (process.env.MEDIA_QUOTA_MB || "").trim();
  if (env) return clampQuotaMb(env) * MB;
  try {
    return clampQuotaMb(await getSetting("media_quota_mb")) * MB;
  } catch (err) {
    console.error("[media] quota setting unavailable:", (err as Error).message);
    return DEFAULT_QUOTA_MB * MB;
  }
}

/** Bytes already on disk under `dir` (recursive, bounded). */
export function dirUsageBytes(dir: string): number {
  let total = 0;
  let seen = 0;
  const walk = (at: string, depth: number): void => {
    if (depth > 4 || seen > 50_000) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(at, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      seen += 1;
      if (seen > 50_000) return;
      const full = `${at}${at.endsWith("/") ? "" : "/"}${entry.name}`;
      try {
        if (entry.isDirectory()) walk(full, depth + 1);
        else if (entry.isFile() && !isUploadTempName(entry.name)) total += fs.statSync(full).size;
      } catch {
        /* a file that vanished mid-walk does not change the answer much */
      }
    }
  };
  walk(dir, 0);
  return total;
}

/**
 * Delete hidden `.upload-*.part` files left behind by an upload that crashed or
 * was killed. A temp file of an upload still running in this process is kept.
 * Returns the number of files removed.
 */
export function cleanupAbandonedUploads(dir: string): number {
  let removed = 0;
  let seen = 0;
  const walk = (at: string, depth: number): void => {
    if (depth > 4 || seen > 50_000) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(at, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      seen += 1;
      if (seen > 50_000) return;
      if (entry.isDirectory()) {
        walk(path.join(at, entry.name), depth + 1);
        continue;
      }
      if (!entry.isFile() || !isUploadTempName(entry.name)) continue;
      const full = path.join(at, entry.name);
      if (uploadTempIsActive(full)) continue;
      try {
        fs.unlinkSync(full);
        unmarkUploadTempActive(full);
        removed += 1;
      } catch {
        /* vanished or not removable — the next sweep will try again */
      }
    }
  };
  walk(dir, 0);
  return removed;
}

/** Free bytes on the volume holding `dir`, or null when the platform hides it. */
export function freeDiskBytes(dir: string): number | null {
  try {
    const stat = fs.statfsSync(dir);
    return stat.bsize * stat.bavail;
  } catch {
    return null;
  }
}

export type MediaBudget = {
  quotaBytes: number;
  usedBytes: number;
  freeBytes: number | null;
  /** Largest single write allowed right now (quota and free space combined). */
  maxBytes: number;
};

/**
 * One station's budget: its own allocation when it has one, else the server's.
 *
 * A station's own number wins over `MEDIA_QUOTA_MB` deliberately: an operator
 * who allocates 50 GB to one radio means it, and an install-wide environment
 * variable set months earlier is not an argument against it.
 */
export async function stationQuotaBytes(diskQuotaMb?: number | null): Promise<number> {
  const own = Math.floor(Number(diskQuotaMb));
  if (Number.isFinite(own) && own > 0) return clampQuotaMb(own) * MB;
  return mediaQuotaBytes();
}

/** True when this station carries an allocation of its own (not the fallback). */
export function hasOwnQuota(diskQuotaMb?: number | null): boolean {
  const own = Math.floor(Number(diskQuotaMb));
  return Number.isFinite(own) && own > 0;
}

/**
 * Current allowance for one station, given its media directory and (when the
 * caller has it) the allocation on the station row.
 */
export async function mediaBudget(dir: string, diskQuotaMb?: number | null): Promise<MediaBudget> {
  // A killed upload leaves its hidden temp file behind. Remove abandoned ones
  // before measuring, so they neither use disk space nor count against quota.
  cleanupAbandonedUploads(dir);
  const quotaBytes = await stationQuotaBytes(diskQuotaMb);
  const usedBytes = dirUsageBytes(dir);
  const freeBytes = freeDiskBytes(dir);
  const quotaLeft = Math.max(0, quotaBytes - usedBytes);
  const diskLeft = freeBytes === null ? Number.MAX_SAFE_INTEGER : Math.max(0, freeBytes - MIN_FREE_BYTES);
  return { quotaBytes, usedBytes, freeBytes, maxBytes: Math.min(quotaLeft, diskLeft) };
}

/** Largest write the FTP server may attempt right now. */
export async function mediaWriteCeiling(dir: string, diskQuotaMb?: number | null): Promise<number> {
  const budget = await mediaBudget(dir, diskQuotaMb);
  return Math.min(budget.maxBytes, MAX_UPLOAD_BYTES);
}

export type WriteVerdict = { ok: true } | { ok: false; error: string; status: number };

/**
 * May `incomingBytes` be written into this station's media directory? The refusal
 * names the limit that actually stopped it (per-file cap, quota, or the disk
 * floor) so the operator knows what to change.
 */
export async function checkMediaWrite(
  dir: string,
  incomingBytes: number,
  diskQuotaMb?: number | null
): Promise<WriteVerdict> {
  const budget = await mediaBudget(dir, diskQuotaMb);
  return checkMediaBudget(budget, incomingBytes, diskQuotaMb);
}

/**
 * The same verdict against a budget already measured, for a streaming upload
 * that checks its size while writing to a temporary file. The temporary file
 * must not be inside `dir` when the budget was measured (it is created after).
 */
export function checkMediaBudget(
  budget: MediaBudget,
  incomingBytes: number,
  diskQuotaMb?: number | null
): WriteVerdict {
  if (!Number.isFinite(incomingBytes) || incomingBytes < 0) {
    return { ok: false, status: 400, error: "Unknown upload size." };
  }
  if (incomingBytes > MAX_UPLOAD_BYTES) {
    return { ok: false, status: 413, error: `File exceeds the ${formatBytes(MAX_UPLOAD_BYTES)} limit.` };
  }
  if (incomingBytes <= budget.maxBytes) return { ok: true };

  const quotaLeft = Math.max(0, budget.quotaBytes - budget.usedBytes);
  if (quotaLeft <= budget.maxBytes) {
    // Name the knob that would actually fix it: a station with an allocation of
    // its own is raised on the station's Settings tab, and the server-wide
    // setting under it never applies to this radio.
    const where = hasOwnQuota(diskQuotaMb)
      ? "this station's Settings tab (Disk allocation)"
      : "Admin → Server settings";
    return {
      ok: false,
      status: 413,
      error:
        `This station's library is full: ${formatBytes(budget.usedBytes)} of ${formatBytes(budget.quotaBytes)} used, ` +
        `${formatBytes(quotaLeft)} left (the upload needs ${formatBytes(incomingBytes)}). ` +
        `Delete some tracks or raise the allocation in ${where}.`,
    };
  }
  return {
    ok: false,
    status: 507,
    error: `The server is low on disk space (${formatBytes(budget.freeBytes ?? 0)} free) — free some up before uploading.`,
  };
}
