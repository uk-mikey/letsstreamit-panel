import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { desc, eq } from "drizzle-orm";
import { db } from "./db";
import { clips } from "./schema";
import { stationDir } from "./streams";
import type { RecordingRow } from "./recordings";

const run = promisify(execFile);

/** Clips live next to the station's recordings so backups cover both. */
export function clipsDir(stationId: string): string {
  const dir = path.join(stationDir(stationId), "clips");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export type ClipRow = typeof clips.$inferSelect;

/**
 * Cut a shareable clip out of an episode with ffmpeg (stream copy — fast and
 * lossless), then register it so the station page and the operator can hand out
 * a download link.
 */
export async function cutClip(input: {
  recording: RecordingRow;
  title: string;
  startSecs: number;
  endSecs: number;
}): Promise<{ ok: true; clip: ClipRow } | { ok: false; error: string }> {
  const start = Math.max(0, Math.floor(input.startSecs));
  const end = Math.floor(input.endSecs);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end - start < 2) {
    return { ok: false, error: "Pick a range of at least 2 seconds." };
  }
  if (input.recording.durationSecs && end > input.recording.durationSecs + 5) {
    return { ok: false, error: "The clip runs past the end of the recording." };
  }
  if (!fs.existsSync(input.recording.filePath)) {
    return { ok: false, error: "Recording file is missing on disk." };
  }

  const out = path.join(clipsDir(input.recording.stationId), `clip-${Date.now().toString(36)}.mp3`);
  try {
    await run(
      "ffmpeg",
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-ss",
        String(start),
        "-to",
        String(end),
        "-i",
        input.recording.filePath,
        "-c",
        "copy",
        out,
      ],
      { timeout: 120_000 }
    );
  } catch (err) {
    return { ok: false, error: `ffmpeg failed: ${(err as Error).message.slice(0, 160)}` };
  }

  let size = 0;
  try {
    size = fs.statSync(out).size;
  } catch {
    return { ok: false, error: "ffmpeg produced no output." };
  }
  if (size === 0) return { ok: false, error: "ffmpeg produced an empty clip." };

  const [clip] = await db()
    .insert(clips)
    .values({
      stationId: input.recording.stationId,
      recordingId: input.recording.id,
      title: (input.title || "Clip").slice(0, 120),
      startSecs: start,
      endSecs: end,
      filePath: out,
    })
    .returning();
  return { ok: true, clip };
}

export async function listClips(stationId: string, limit = 50): Promise<ClipRow[]> {
  return await db()
    .select()
    .from(clips)
    .where(eq(clips.stationId, stationId))
    .orderBy(desc(clips.createdAt))
    .limit(limit);
}

export async function deleteClip(id: string): Promise<void> {
  const rows = await db().select().from(clips).where(eq(clips.id, id)).limit(1);
  const clip = rows[0];
  if (clip) {
    try {
      fs.unlinkSync(clip.filePath);
    } catch {
      /* file already gone */
    }
  }
  await db().delete(clips).where(eq(clips.id, id));
}
