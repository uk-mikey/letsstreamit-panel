/**
 * Library QC — looking at the files themselves.
 *
 * The engine already normalises and crossfades at playback time, but it cannot
 * fix a file that starts with six seconds of silence, was mastered 20 dB quiet,
 * or exists twice in the library under two names. Those are the things that make
 * an AutoDJ sound amateur, and they are properties of the file, so this scans in
 * bounded batches with ffmpeg and records what it found in `media_qc`.
 *
 * Deliberately cheap: each file is analysed at its head and tail (20 s each) and
 * for peak level, not decoded end to end. A six-minute track costs about a
 * second; a batch of eight fits comfortably inside one request, and the UI keeps
 * calling until `remaining` is zero.
 *
 * Nothing here deletes or rewrites audio — it reports, and the operator decides.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { and, asc, desc, eq, isNull, or, sql } from "drizzle-orm";
import { db } from "./db";
import { mediaFiles, mediaQc } from "./schema";
import { mediaDir } from "./streams";

const run = promisify(execFile);

export const QC_ISSUES = [
  "no-title",
  "no-artist",
  "lead-silence",
  "tail-silence",
  "quiet",
  "clipped",
  "duplicate",
  "unreadable",
] as const;
export type QcIssue = (typeof QC_ISSUES)[number];

export type QcResult = {
  mediaId: string;
  stationId: string;
  checkedAt: Date;
  issues: string;
  leadSilenceSecs: number | null;
  tailSilenceSecs: number | null;
  peakDb: number | null;
  note: string;
};

/** Window the head and tail checks look at. */
const HEAD_WINDOW_SECS = 20;
/** Window the tail check looks back over when the file's duration is unknown. */
const DEFAULT_TAIL_WINDOW = 20;

/** Thresholds, in one place so the UI copy can cite them. */
export const QC_LIMITS = {
  /** More lead or tail silence than this is reported. */
  silenceSecs: 2,
  /** A track peaking below this is quiet enough to need a re-master. */
  quietDb: -24,
  /** Within this of full scale counts as clipping risk. */
  clipDb: -0.1,
};

export function issuesOf(csv: string | null | undefined): QcIssue[] {
  return (csv ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s): s is QcIssue => (QC_ISSUES as readonly string[]).includes(s));
}

/** Absolute path of a library row (rows may store either an absolute or relative path). */
function absPath(stationId: string, filePath: string): string {
  return path.isAbsolute(filePath) ? filePath : path.join(mediaDir(stationId), filePath);
}

let ffmpegAvailable: boolean | null = null;

/** Is ffmpeg on this host? Cached: the answer cannot change mid-process. */
export async function qcAvailable(): Promise<boolean> {
  if (ffmpegAvailable !== null) return ffmpegAvailable;
  try {
    await run("ffmpeg", ["-hide_banner", "-version"], { timeout: 5000 });
    ffmpegAvailable = true;
  } catch {
    ffmpegAvailable = false;
  }
  return ffmpegAvailable;
}

/** Run ffmpeg for its stderr report (silencedetect/volumedetect write there). */
async function filterReport(args: string[]): Promise<string> {
  try {
    const { stderr } = await run("ffmpeg", ["-hide_banner", "-nostats", ...args, "-f", "null", "-"], {
      timeout: 30_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    return stderr;
  } catch (err) {
    // A non-zero exit still carries the report; only rethrow when there is none.
    const stderr = (err as { stderr?: string }).stderr;
    if (typeof stderr === "string" && stderr.length > 0) return stderr;
    throw err;
  }
}

function lastNumber(report: string, field: string): number | null {
  const matches = [...report.matchAll(new RegExp(`${field}:\\s*(-?[0-9.]+)`, "g"))];
  const last = matches[matches.length - 1];
  return last ? Number(last[1]) : null;
}

type Silence = { start: number; end: number | null };

const SILENCE_START = /silence_start:\s*(-?[0-9.]+)/;
const SILENCE_END = /silence_end:\s*(-?[0-9.]+)/;

/**
 * Every silence in a silencedetect report, in order. A silence that runs to the
 * end of the stream has no `silence_end`, which is what makes trailing silence
 * distinguishable from a quiet gap in the middle of a track.
 */
export function parseSilences(report: string): Silence[] {
  const out: Silence[] = [];
  for (const line of report.split("\n")) {
    const start = SILENCE_START.exec(line);
    if (start) {
      out.push({ start: Number(start[1]), end: null });
      continue;
    }
    const end = SILENCE_END.exec(line);
    if (end && out.length > 0) out[out.length - 1].end = Number(end[1]);
  }
  return out;
}

/**
 * Measure one file: leading silence, trailing silence and peak level.
 *
 * Leading silence is the *first* silence and only when the file opens on it — an
 * earlier version took the last silence in the head window, so a quiet bar two
 * seconds in hid a real lead-in. Trailing silence is a silence that reaches the
 * end: with the row's duration that is exact; without it, ffmpeg's own figure or
 * how far the last silence reaches into the window is the best available answer.
 */
export async function analyseFile(
  file: string,
  durationSecs?: number | null
): Promise<{ leadSilenceSecs: number | null; tailSilenceSecs: number | null; peakDb: number | null }> {
  const headReport = await filterReport(["-i", file, "-t", String(HEAD_WINDOW_SECS), "-af", "silencedetect=noise=-50dB:d=0.5"]);
  const tailReport = await filterReport(["-sseof", "-20", "-i", file, "-af", "silencedetect=noise=-50dB:d=0.5"]);
  const peak = await filterReport(["-i", file, "-t", "30", "-af", "volumedetect"]);

  const first = parseSilences(headReport)[0];
  const leadSilenceSecs = first && first.start < 0.5 && first.end !== null ? Math.round(first.end) : 0;

  const silences = parseSilences(tailReport);
  const last = silences[silences.length - 1];
  let tailSilenceSecs = 0;
  if (last) {
    if (durationSecs && durationSecs > 0 && last.start < durationSecs + 1) {
      const reachesEnd = last.end === null || last.end >= durationSecs - 0.5;
      tailSilenceSecs = reachesEnd ? Math.round(Math.max(0, durationSecs - last.start)) : 0;
    } else if (last.end === null) {
      const reported = lastNumber(tailReport, "silence_duration");
      tailSilenceSecs = Math.round(reported ?? Math.max(0, DEFAULT_TAIL_WINDOW - Math.max(0, last.start)));
    }
  }

  return { leadSilenceSecs, tailSilenceSecs, peakDb: lastNumber(peak, "max_volume") };
}

/**
 * Files to check: never checked, or checked more than 30 days ago (a track can
 * be replaced by a re-encode under the same row).
 */
async function pendingMedia(stationId: string, limit: number) {
  const cutoff = new Date(Date.now() - 30 * 86_400_000);
  return db()
    .select({
      id: mediaFiles.id,
      path: mediaFiles.path,
      title: mediaFiles.title,
      artist: mediaFiles.artist,
      sizeBytes: mediaFiles.sizeBytes,
      duration: mediaFiles.duration,
    })
    .from(mediaFiles)
    .leftJoin(mediaQc, eq(mediaQc.mediaId, mediaFiles.id))
    .where(and(eq(mediaFiles.stationId, stationId), or(isNull(mediaQc.mediaId), sql`${mediaQc.checkedAt} < ${cutoff}`)))
    .orderBy(asc(mediaFiles.createdAt))
    .limit(limit);
}

/**
 * Check the next `limit` unchecked files and record the results.
 *
 * Duplicates are marked across the whole library rather than only the batch: two
 * copies of the same file are a duplicate whether or not they were scanned in the
 * same call, so the check compares each scanned row against every sibling with
 * the same byte size and a duration within a second.
 */
export async function scanBatch(stationId: string, limit = 8): Promise<{ checked: number; remaining: number; failed: string[] }> {
  if (!(await qcAvailable())) {
    throw new Error("ffmpeg is not installed on this server, so the library cannot be analysed.");
  }
  // Ten files a request: three ffmpeg runs each at a 30 s timeout would otherwise
  // let one click hold a request open for minutes.
  const batch = await pendingMedia(stationId, Math.min(10, Math.max(1, limit)));
  const all = await db()
    .select({ id: mediaFiles.id, sizeBytes: mediaFiles.sizeBytes, duration: mediaFiles.duration })
    .from(mediaFiles)
    .where(eq(mediaFiles.stationId, stationId));

  const failed: string[] = [];
  let checked = 0;
  for (const row of batch) {
    const file = absPath(stationId, row.path);
    const issues: QcIssue[] = [];
    let lead: number | null = null;
    let tail: number | null = null;
    let peak: number | null = null;
    let note = "";
    try {
      if (!fs.existsSync(file)) throw new Error("The file is not on disk.");
      const measured = await analyseFile(file, row.duration);
      lead = measured.leadSilenceSecs;
      tail = measured.tailSilenceSecs;
      peak = measured.peakDb;
      if (lead !== null && lead > QC_LIMITS.silenceSecs) issues.push("lead-silence");
      if (tail !== null && tail > QC_LIMITS.silenceSecs) issues.push("tail-silence");
      if (peak !== null && peak < QC_LIMITS.quietDb) issues.push("quiet");
      if (peak !== null && peak > QC_LIMITS.clipDb) issues.push("clipped");
    } catch (err) {
      issues.push("unreadable");
      note = (err as Error).message.slice(0, 200);
    }
    if (!row.title || !row.title.trim()) issues.push("no-title");
    if (!row.artist || !row.artist.trim()) issues.push("no-artist");
    const twin = all.find(
      (other) =>
        other.id !== row.id &&
        row.sizeBytes !== null &&
        other.sizeBytes === row.sizeBytes &&
        row.duration !== null &&
        other.duration !== null &&
        Math.abs(other.duration - row.duration) <= 1
    );
    if (twin) issues.push("duplicate");

    await db()
      .insert(mediaQc)
      .values({
        mediaId: row.id,
        stationId,
        issues: issues.join(","),
        leadSilenceSecs: lead,
        tailSilenceSecs: tail,
        peakDb: peak,
        note,
      })
      .onConflictDoUpdate({
        target: mediaQc.mediaId,
        set: {
          checkedAt: new Date(),
          issues: issues.join(","),
          leadSilenceSecs: lead,
          tailSilenceSecs: tail,
          peakDb: peak,
          note,
        },
      });
    checked += 1;
    if (issues.includes("unreadable")) failed.push(row.title || row.path);
  }

  const remaining = await db()
    .select({ n: sql<number>`count(*)::int` })
    .from(mediaFiles)
    .leftJoin(mediaQc, eq(mediaQc.mediaId, mediaFiles.id))
    .where(
      and(
        eq(mediaFiles.stationId, stationId),
        or(isNull(mediaQc.mediaId), sql`${mediaQc.checkedAt} < ${new Date(Date.now() - 30 * 86_400_000)}`)
      )
    );

  return { checked, remaining: remaining[0]?.n ?? 0, failed };
}

export type QcSummary = {
  total: number;
  scanned: number;
  counts: Record<QcIssue, number>;
  offenders: {
    mediaId: string;
    title: string;
    issues: QcIssue[];
    peakDb: number | null;
    leadSilenceSecs: number | null;
    tailSilenceSecs: number | null;
  }[];
};

/** Aggregate the recorded results for the Media tab. */
export async function qcSummary(stationId: string, limit = 12): Promise<QcSummary> {
  const [rows, totals] = await Promise.all([
    db()
      .select({
        mediaId: mediaQc.mediaId,
        title: sql<string>`coalesce(${mediaFiles.title}, ${mediaFiles.path})`,
        issues: mediaQc.issues,
        peakDb: mediaQc.peakDb,
        leadSilenceSecs: mediaQc.leadSilenceSecs,
        tailSilenceSecs: mediaQc.tailSilenceSecs,
      })
      .from(mediaQc)
      .innerJoin(mediaFiles, eq(mediaFiles.id, mediaQc.mediaId))
      .where(eq(mediaQc.stationId, stationId))
      .orderBy(desc(mediaQc.checkedAt)),
    db()
      .select({ n: sql<number>`count(*)::int` })
      .from(mediaFiles)
      .where(eq(mediaFiles.stationId, stationId)),
  ]);

  const counts = Object.fromEntries(QC_ISSUES.map((i) => [i, 0])) as Record<QcIssue, number>;
  for (const row of rows) for (const issue of issuesOf(row.issues)) counts[issue] += 1;
  const offenders = rows
    .filter((r) => issuesOf(r.issues).length > 0)
    .slice(0, limit)
    .map((r) => ({
      mediaId: r.mediaId,
      title: r.title,
      issues: issuesOf(r.issues),
      peakDb: r.peakDb,
      leadSilenceSecs: r.leadSilenceSecs,
      tailSilenceSecs: r.tailSilenceSecs,
    }));

  return { total: totals[0]?.n ?? 0, scanned: rows.length, counts, offenders };
}
