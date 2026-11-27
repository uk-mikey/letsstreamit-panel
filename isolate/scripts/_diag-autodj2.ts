/**
 * Scratch: the panel's contract with the engine, live.
 *
 * `refreshRotation` (src/lib/rotation.ts) keeps `rotation.m3u` as a window whose
 * head is the NEXT track: every tick it drops the file that is on air and tops
 * the window back up. The engine reads it as `playlist(mode="normal",
 * reload_mode="watch")`, i.e. it re-reads the file whenever it changes.
 *
 * This runs the real generated script and rewrites the list exactly the way the
 * panel does on each track change, then reports what actually played. Deleted
 * once it has run.
 */
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { liquidsoapScript, mediaDir, nowPlayingStateFile, stationDir } from "../src/lib/streams";

async function main() {
  const id = randomUUID();
  const dir = stationDir(id);
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(mediaDir(id), { recursive: true });
  const files = [220, 440, 660].map((hz, i) => {
    const p = path.join(mediaDir(id), `tone-${i}.mp3`);
    execFileSync("ffmpeg", [
      "-v", "error", "-f", "lavfi", "-i", `sine=frequency=${hz}:duration=4`,
      "-metadata", `title=Tone ${i}`, "-y", p,
    ]);
    return p;
  });
  const m3u = path.join(dir, "rotation.m3u");
  // The panel's window: the head is the next track to play.
  let window = files.slice();
  const write = () => fs.writeFileSync(m3u, ["#EXTM3U", ...window].join("\n") + "\n");
  write();

  const script = liquidsoapScript({
    id, name: "Diag", engine: "icecast", kind: "audio", port: 58998, mount: "/stream",
    sourcePassword: "diag-secret", bitrate: 128, ladder: "", crossfade: 0,
    normalize: false, recordShows: false, noRepeatMinutes: 0,
  } as never);
  const probe = path.join(dir, "probe2.mp3");
  const liq = path.join(dir, "diag2.liq");
  fs.writeFileSync(
    liq,
    script.replace(/^output\.icecast\([^\n]*$/gm, `output.file(%mp3(bitrate=128), "${probe}", src)`)
  );
  const state = nowPlayingStateFile(id);
  fs.rmSync(state, { force: true });

  const child = spawn("liquidsoap", [liq], { stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  child.stdout?.on("data", (b) => { log += b; });
  child.stderr?.on("data", (b) => { log += b; });

  const played: string[] = [];
  const notes: string[] = [];
  let ticks = 0;
  try {
    for (let i = 0; i < 130; i += 1) {
      await new Promise((r) => setTimeout(r, 250));
      if (child.exitCode !== null) break;
      let raw = "";
      try {
        raw = fs.readFileSync(state, "utf8").trim();
      } catch {
        continue;
      }
      if (!raw) continue;
      if (raw === played[played.length - 1]) continue;
      played.push(raw);
      notes.push(`t=${(i * 0.25).toFixed(2)}s played ${path.basename(raw)}`);
      // What the panel's next tick writes: the track on air is dropped from the
      // window and put back at the tail (it has been heard), the head stays the
      // next track to play.
      window = [...window.filter((f) => f !== raw), raw];
      write();
      ticks += 1;
      if (ticks >= 8) break;
    }
  } finally {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      await new Promise<void>((resolve) => { child.once("exit", () => resolve()); setTimeout(resolve, 3000); });
    }
  }
  console.log("played:\n  " + notes.join("\n  "));
  const names = played.map((p) => path.basename(p));
  let repeats = 0;
  for (let i = 1; i < names.length; i += 1) if (names[i] === names[i - 1]) repeats += 1;
  console.log("distinct tracks:", new Set(names).size, "· back-to-back repeats:", repeats);
  const interesting = log.split("\n").filter((l) => /[Ee]rror|Exception|could not|Unable/i.test(l)).slice(0, 10);
  if (interesting.length) console.log("engine diagnostics:\n  " + interesting.join("\n  "));
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(mediaDir(id), { recursive: true, force: true });
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
