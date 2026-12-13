import { spawn } from "node:child_process";
import fs from "node:fs";

/**
 * AutoDJ loudness levelling.
 *
 * A library is rarely mastered consistently: one track is −9 LUFS, the next −16,
 * and the AutoDJ plays them at whatever gain the file carries, so the audience
 * reaches for the volume knob every three minutes. The station's `normalize`
 * flag already existed; this is what makes it mean something on ingest — ffmpeg
 * re-encodes a copy at −16 LUFS integrated, −1.5 dBTP, and the library row
 * points at that copy.
 *
 * Deliberately conservative:
 *
 *   - the original file is kept (the levelled copy is `<name>.loud.mp3`), so a
 *     bad transcode can never destroy someone's master;
 *   - a missing ffmpeg, a timeout or any non-zero exit leaves the original in
 *     place and reports why — levelling is a nicety, an upload is not;
 *   - it runs only when the station asked for it (`stations.normalize`), because
 *     re-encoding costs CPU and a station that wants bit-exact files must keep
 *     them.
 */
const FFMPEG = process.env.FFMPEG_BIN || "/usr/bin/ffmpeg";
const TIMEOUT_MS = 5 * 60_000;

export function levellingAvailable(): boolean {
  try {
    return fs.existsSync(/* turbopackIgnore: true */ FFMPEG);
  } catch {
    return false;
  }
}

export type LevelResult = { ok: boolean; path?: string; error?: string };

/**
 * Produce a loudness-normalised MP3 beside `file`. Resolves (never rejects) so
 * the caller can keep the original on any failure.
 */
export function levelTrack(file: string, bitrate: number): Promise<LevelResult> {
  return new Promise((resolve) => {
    if (!levellingAvailable()) return resolve({ ok: false, error: `ffmpeg is not installed (${FFMPEG})` });
    const target = `${file.replace(/\.[^.]+$/, "")}.loud.mp3`;
    const args = [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-i",
      file,
      // EBU R128 integrated target used by every streaming platform; the true
      // peak leaves headroom for lossy encoders downstream.
      "-af",
      "loudnorm=I=-16:TP=-1.5:LRA=11",
      "-c:a",
      "libmp3lame",
      "-b:a",
      `${Math.max(32, Math.min(320, Math.round(bitrate)))}k`,
      target,
    ];
    const child = spawn(/* turbopackIgnore: true */ FFMPEG, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < 2000) stderr += chunk.toString();
    });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      fs.rmSync(target, { force: true });
      resolve({ ok: false, error: "ffmpeg timed out" });
    }, TIMEOUT_MS);

    child.on("error", (err) => {
      clearTimeout(timer);
      fs.rmSync(target, { force: true });
      resolve({ ok: false, error: err.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0 && fs.existsSync(target) && fs.statSync(target).size > 0) {
        return resolve({ ok: true, path: target });
      }
      fs.rmSync(target, { force: true });
      resolve({ ok: false, error: stderr.trim().slice(0, 300) || `ffmpeg exited with ${code}` });
    });
  });
}
