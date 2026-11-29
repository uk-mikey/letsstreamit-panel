#!/usr/bin/env tsx
/**
 * Red5 Free · generated config, RTMP startup and the ffmpeg HLS bridge.
 *
 * The open-source Red5 server is RTMP-only and its release is a Java
 * distribution, so this check uses a fake tree and a fake ffmpeg. It proves the
 * parts the panel owns: the free server is configured on its own port without a
 * licence, a bridge is started once per stream key, its manifest is read through
 * the proxy helpers, and the manifest rewrite stays on the panel's own route.
 *
 *   npx tsx scripts/verify-red5-free.ts
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BASE_DIR } from "../src/lib/streams";

let checks = 0;
let failures = 0;

function check(name: string, ok: boolean, detail?: unknown): void {
  checks += 1;
  if (ok) {
    console.log(`  PASS  ${name}`);
    return;
  }
  failures += 1;
  console.log(`  FAIL  ${name}${detail === undefined ? "" : `  ${JSON.stringify(detail)}`}`);
}

function section(title: string): void {
  console.log(`\n${title}`);
}

function property(text: string, key: string): string | undefined {
  return text.split(/\r?\n/).find((line) => line.startsWith(`${key}=`))?.slice(key.length + 1);
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

function readPid(file: string): number | undefined {
  try {
    const pid = Number(fs.readFileSync(file, "utf8").trim());
    return Number.isFinite(pid) && pid > 0 ? pid : undefined;
  } catch {
    return undefined;
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function main(): Promise<void> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "lss-red5free-"));
  const conf = path.join(home, "conf", "red5.properties");
  const live = path.join(home, "webapps", "live");
  const spawnLog = path.join(home, "red5-spawns.log");
  const ffmpegLog = path.join(home, "ffmpeg-spawns.log");
  const fakeFfmpeg = path.join(home, "ffmpeg");
  const ingress = path.join(BASE_DIR, "stations", "ingress");
  const pidFile = path.join(ingress, "red5free.pid");
  const logFile = path.join(ingress, "red5free.log");
  const hlsRoot = path.join(ingress, "red5free-hls");
  const streamKey = `verify-red5free-${process.pid}`;
  const hlsDir = path.join(hlsRoot, streamKey);

  const priorPid = readPid(pidFile);
  if (priorPid && alive(priorPid)) {
    throw new Error("A real Red5 Free ingest is running; stop it before running verify:red5-free.");
  }

  const logExisted = fs.existsSync(logFile);
  const logSize = logExisted ? fs.statSync(logFile).size : 0;
  let video: typeof import("../src/lib/video") | undefined;

  try {
    fs.mkdirSync(path.join(home, "conf"), { recursive: true });
    fs.mkdirSync(live, { recursive: true });
    fs.writeFileSync(
      path.join(home, "red5.sh"),
      `#!/bin/sh\nprintf 'spawn\\n' >> "${spawnLog}"\nexec sleep 120\n`,
      { mode: 0o755 }
    );
    fs.writeFileSync(conf, "rtmp.port=1935\nhttp.port=5080\nrtmp.host=0.0.0.0\n");
    fs.writeFileSync(fakeFfmpeg, `#!/bin/sh
printf 'spawn\\n' >> "${ffmpegLog}"
for last in "$@"; do :; done
dir=$(dirname "$last")
printf '#EXTM3U\\n#EXT-X-VERSION:3\\n#EXT-X-MEDIA-SEQUENCE:0\\n#EXTINF:2.000,\\nsegment-00000.ts\\n' > "$last"
printf 'segment' > "$dir/segment-00000.ts"
exec sleep 120
`, { mode: 0o755 });

    process.env.RED5_FREE_HOME = home;
    process.env.RED5_FREE_BIN = path.join(home, "red5.sh");
    process.env.FFMPEG_BIN = fakeFfmpeg;
    process.env.RED5_FREE_RTMP_PORT = "19390";
    process.env.RED5_FREE_HTTP_PORT = "15082";

    video = await import("../src/lib/video");

    section("Red5 Free · install tree and generated config");
    const first = await video.ensureIngest("red5free");
    check("the free server passes its distribution check and starts", first.ok, first.ok ? "" : first.error);
    if (!first.ok) return;
    check("a free server needs no LICENSE.KEY", !fs.existsSync(path.join(home, "LICENSE.KEY")));
    await waitFor(() => fs.existsSync(spawnLog));
    check("the free launcher was started", fs.existsSync(spawnLog));
    check("the generated pid file points at the running ingest", video.ingestRunning("red5free"));
    const props = fs.readFileSync(conf, "utf8");
    check("RTMP runs on its own port", property(props, "rtmp.port") === "19390");
    check("RTMP listens on all interfaces", property(props, "rtmp.host") === "0.0.0.0");
    check("the HTTP listener stays on loopback", property(props, "http.host") === "127.0.0.1");
    check("the HTTP listener has its own port", property(props, "http.port") === "15082");

    section("Red5 Free · ffmpeg HLS bridge");
    const startBridge = video.ensureRed5FreeHls(streamKey);
    check("the bridge starts for a current stream key", startBridge.ok, startBridge.ok ? "" : startBridge.error);
    await waitFor(() => fs.existsSync(path.join(hlsDir, "index.m3u8")));
    check("the bridge wrote a manifest", fs.existsSync(path.join(hlsDir, "index.m3u8")));
    check("the bridge is discoverable as fresh", video.red5FreeManifestFresh(streamKey));
    const cached = video.ensureRed5FreeHls(streamKey);
    check("a second call reuses the running bridge", cached.ok && fs.readFileSync(ffmpegLog, "utf8").trim().split("\n").length === 1);

    const manifest = video.readRed5FreeHlsFile(streamKey, "index.m3u8")?.toString("utf8") ?? "";
    check("the manifest is readable through the proxy helper", manifest.includes("segment-00000.ts"));
    check("a segment is readable through the proxy helper", video.readRed5FreeHlsFile(streamKey, "segment-00000.ts")?.toString() === "segment");
    check("the expected numbered segment is accepted", video.resolveHlsFile("red5free", streamKey, "segment-00001.ts") === "segment-00001.ts");
    check("traversal is refused", video.resolveHlsFile("red5free", streamKey, "../index.m3u8") === null);
    check("the bridge can serve the player's entry file", video.resolveHlsFile("red5free", streamKey, "index.m3u8") === "index.m3u8");

    const rewritten = video.rewritePlaylist(manifest, "station-id", streamKey, "", "red5free");
    check(
      "the manifest points segments at the panel's own proxy",
      rewritten.includes("/api/stations/station-id/video?file=segment-00000.ts"),
      rewritten
    );

    section("Red5 Free · live status");
    const status = await video.videoStatus(streamKey, "red5free");
    check("a fresh bridge manifest reports the station live", status.live, status);
    check("the publisher path is the station's own key", status.publisher === video.videoPathFor(streamKey), status);
    check("the ingest is reported up", status.ingestUp, status);
    check("players ask for the same index.m3u8 entry", video.hlsEntryFile("red5free", streamKey) === "index.m3u8");

    section("Red5 Free · key rotation cleanup");
    const bridgePid = path.join(hlsDir, "packager.pid");
    check("the bridge records its pid", fs.existsSync(bridgePid));
    video.stopRed5FreeHls(streamKey);
    await waitFor(() => !fs.existsSync(bridgePid));
    check("stopping one bridge removes its pid", !fs.existsSync(bridgePid));

    section("Red5 Free · invalid bridge input");
    check("an empty key is refused", !video.ensureRed5FreeHls("").ok);
    check("a slash in the key is refused", !video.ensureRed5FreeHls("../other").ok);
  } finally {
    if (video) video.stopIngest("red5free");
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(hlsDir, { recursive: true, force: true });
    if (logExisted) {
      try {
        fs.truncateSync(logFile, logSize);
      } catch {
        /* ignore */
      }
    } else {
      fs.rmSync(logFile, { force: true });
    }
  }
}

main()
  .then(() => {
    console.log(`\n${checks} checks · ${failures ? `${failures} CHECK(S) FAILED` : "ALL CHECKS PASSED"}`);
    if (failures) process.exitCode = 1;
  })
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
