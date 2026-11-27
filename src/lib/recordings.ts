import fs from "node:fs";
import path from "node:path";
import { desc, eq } from "drizzle-orm";
import { db } from "./db";
import { integrationValue } from "./integration-env";
import { recordings } from "./schema";
import { stationDir } from "./streams";
import { remoteConfigured, uploadFile } from "./storage";
import { validateChapters, type Chapter } from "./programming-shared";

/**
 * Recorded shows & episode archive (features 3 & 4).
 *
 * The AutoDJ writes one MP3 per engine run into `<station>/recordings` when the
 * station has recording enabled; the scheduler registers finished files here,
 * pushes them to off-site storage (S3/R2 or an HTTP destination) and starts an
 * AssemblyAI transcription job that comes back with a transcript, a summary and
 * auto-generated chapters.
 *
 * Credential: ASSEMBLYAI_API_KEY, set in Admin → Integrations (or in the server's
 * own environment, which wins). Without it episodes still archive, just without
 * transcripts.
 */

export type RecordingRow = typeof recordings.$inferSelect;

export function recordingsDir(stationId: string): string {
  const dir = path.join(stationDir(stationId), "recordings");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function transcriptionConfigured(): boolean {
  return integrationValue("ASSEMBLYAI_API_KEY") !== "";
}

/** Register finished recording files. Files still being written are skipped. */
export async function registerRecordings(stationId: string): Promise<number> {
  const dir = recordingsDir(stationId);
  let files: string[] = [];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith(".mp3"));
  } catch {
    return 0;
  }
  const known = new Set(
    (
      await db()
        .select({ filePath: recordings.filePath })
        .from(recordings)
        .where(eq(recordings.stationId, stationId))
    ).map((r) => r.filePath)
  );

  let added = 0;
  for (const file of files) {
    const full = path.join(dir, file);
    if (known.has(full)) continue;
    let stat: fs.Stats;
    try {
      stat = fs.statSync(full);
    } catch {
      continue;
    }
    // A file touched in the last minute is still being recorded.
    if (Date.now() - stat.mtimeMs < 60_000) continue;

    let duration: number | null = null;
    try {
      const mm = await import("music-metadata");
      const meta = await mm.parseFile(full, { duration: true });
      duration = meta.format.duration ? Math.round(meta.format.duration) : null;
    } catch {
      /* duration is optional */
    }

    await db().insert(recordings).values({
      stationId,
      title: file.replace(/\.mp3$/, ""),
      filePath: full,
      sizeBytes: stat.size,
      durationSecs: duration,
      status: "ready",
    });
    added++;
  }
  return added;
}

export async function listRecordings(stationId: string, limit = 100): Promise<RecordingRow[]> {
  return await db()
    .select()
    .from(recordings)
    .where(eq(recordings.stationId, stationId))
    .orderBy(desc(recordings.createdAt))
    .limit(limit);
}

export async function getRecording(id: string): Promise<RecordingRow | null> {
  const rows = await db().select().from(recordings).where(eq(recordings.id, id)).limit(1);
  return rows[0] ?? null;
}

/** Copy an episode to off-site storage so listeners stream it from there. */
export async function uploadRecording(rec: RecordingRow) {
  if (!remoteConfigured()) {
    return { ok: false as const, error: "Off-site storage is not configured (set S3_* or UPLOAD_URL)." };
  }
  let body: Buffer;
  try {
    body = fs.readFileSync(rec.filePath);
  } catch {
    await db().update(recordings).set({ status: "failed" }).where(eq(recordings.id, rec.id));
    return { ok: false as const, error: "Recording file is missing on disk." };
  }
  const res = await uploadFile(
    `recordings/${rec.stationId}/${path.basename(rec.filePath)}`,
    body,
    "audio/mpeg"
  );
  await db()
    .update(recordings)
    .set(res.ok ? { status: "uploaded", remoteKey: res.location } : { status: "failed" })
    .where(eq(recordings.id, rec.id));
  return res;
}

const AAI = "https://api.assemblyai.com/v2";

function aaiHeaders(): Record<string, string> {
  return { authorization: integrationValue("ASSEMBLYAI_API_KEY") };
}

/** Start a transcription job for an episode (transcript + summary + chapters). */
export async function startTranscription(rec: RecordingRow): Promise<{ ok: boolean; error?: string }> {
  if (!transcriptionConfigured()) {
    await db()
      .update(recordings)
      .set({ transcriptStatus: "unconfigured" })
      .where(eq(recordings.id, rec.id));
    return {
      ok: false,
      error: "Transcription is not configured — add an AssemblyAI key in Admin → Integrations.",
    };
  }
  try {
    const body = fs.readFileSync(rec.filePath);
    const up = await fetch(`${AAI}/upload`, {
      method: "POST",
      headers: aaiHeaders(),
      body: new Uint8Array(body),
      signal: AbortSignal.timeout(300_000),
    });
    const upData = (await up.json()) as { upload_url?: string; error?: string };
    if (!up.ok || !upData.upload_url) throw new Error(upData.error || `upload failed (${up.status})`);

    const job = await fetch(`${AAI}/transcript`, {
      method: "POST",
      headers: { ...aaiHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ audio_url: upData.upload_url, summarization: true, auto_chapters: true }),
      signal: AbortSignal.timeout(30_000),
    });
    const jobData = (await job.json()) as { id?: string; error?: string };
    if (!job.ok || !jobData.id) throw new Error(jobData.error || `transcript failed (${job.status})`);

    await db()
      .update(recordings)
      .set({ transcriptStatus: "pending", transcriptJobId: jobData.id })
      .where(eq(recordings.id, rec.id));
    return { ok: true };
  } catch (err) {
    await db()
      .update(recordings)
      .set({ transcriptStatus: `failed: ${(err as Error).message}`.slice(0, 200) })
      .where(eq(recordings.id, rec.id));
    return { ok: false, error: (err as Error).message };
  }
}

/**
 * Poll pending transcription jobs (called by the scheduler) and store the
 * finished transcript, summary and chapter markers.
 */
export async function pollTranscriptions(): Promise<number> {
  if (!transcriptionConfigured()) return 0;
  const pending = await db()
    .select()
    .from(recordings)
    .where(eq(recordings.transcriptStatus, "pending"))
    .limit(5);
  let done = 0;
  for (const rec of pending) {
    if (!rec.transcriptJobId) continue;
    try {
      const res = await fetch(`${AAI}/transcript/${rec.transcriptJobId}`, {
        headers: aaiHeaders(),
        signal: AbortSignal.timeout(20_000),
      });
      const data = (await res.json()) as {
        status?: string;
        text?: string;
        summary?: string;
        chapters?: { headline?: string; summary?: string; start?: number }[];
        error?: string;
      };
      if (data.status === "completed") {
        await db()
          .update(recordings)
          .set({
            transcript: (data.text || "").slice(0, 200_000),
            summary: (data.summary || "").slice(0, 4_000),
            topics: data.chapters ? JSON.stringify(data.chapters).slice(0, 20_000) : null,
            transcriptStatus: "done",
          })
          .where(eq(recordings.id, rec.id));
        done++;
      } else if (data.status === "error") {
        await db()
          .update(recordings)
          .set({ transcriptStatus: `failed: ${(data.error || "unknown error").slice(0, 160)}` })
          .where(eq(recordings.id, rec.id));
      }
    } catch {
      /* try again next tick */
    }
  }
  return done;
}

export function recordingChapters(rec: { manualChapters: string | null; topics: string | null; durationSecs: number | null }): Chapter[] {
  if (rec.manualChapters !== null) {
    try { return validateChapters(JSON.parse(rec.manualChapters), rec.durationSecs) || []; } catch { return []; }
  }
  return parseChapters(rec.topics);
}

export function parseChapters(topics: string | null): { headline: string; start: number }[] {
  if (!topics) return [];
  try {
    const parsed = JSON.parse(topics) as { headline?: string; start?: number }[];
    return parsed
      .filter((c) => typeof c.start === "number")
      .map((c) => ({ headline: c.headline || "Chapter", start: Math.round((c.start || 0) / 1000) }));
  } catch {
    return [];
  }
}
