import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { db } from "./db";
import { stations } from "./schema";
import { RUNTIME_ROOT, stationDir } from "./streams";
import { rewritePlaylist as rewriteHlsPlaylist, proxyUrlFor } from "./hls";
import { VIDEO_ENGINE, type EngineReport } from "./engines";

// ---------------------------------------------------------------------------
// Live video (RTMP ingest -> HLS playback)
//
// DJs publish with OBS to the RTMP listener; MediaMTX (a single static Go
// binary, managed exactly like the audio engines) restreams every published
// path as HLS. The panel proxies that HLS through its own origin so playback
// is same-origin HTTPS with no extra public port and no mixed-content blocks.
//
// Config keys and the control API shape below are taken from MediaMTX's own
// mediamtx.yml / api/openapi.yaml, not guessed.
// ---------------------------------------------------------------------------

export const BIN = {
  mediamtx: process.env.MEDIAMTX_BIN || "/usr/local/bin/mediamtx",
  ffmpeg: process.env.FFMPEG_BIN || "/usr/bin/ffmpeg",
};

/** RTMP ingest (what the DJ points OBS at) and HLS output (loopback only). */
export const RTMP_PORT = Number(process.env.VIDEO_RTMP_PORT || 1935);
export const HLS_PORT = Number(process.env.VIDEO_HLS_PORT || 8888);
export const API_PORT = Number(process.env.VIDEO_API_PORT || 9997);

const INGRESS_DIR = path.join(RUNTIME_ROOT, "ingress");
const PID_FILE = path.join(INGRESS_DIR, "mediamtx.pid");
const LOG_FILE = path.join(INGRESS_DIR, "mediamtx.log");
const CONF_FILE = path.join(INGRESS_DIR, "mediamtx.yml");

/** In-process handle on the single shared ingest server. */
const globalVt = globalThis as unknown as { __lsiIngest?: ChildProcess };

export function videoAvailabilities(): { mediamtx: boolean; ffmpeg: boolean } {
  return {
    mediamtx: fs.existsSync(BIN.mediamtx),
    ffmpeg: fs.existsSync(BIN.ffmpeg),
  };
}

/**
 * Why the ingest binary would not run — the same two states the audio engines
 * report (`engineTrouble` in src/lib/streams.ts): absent, or present without
 * its executable bit, which `spawn` refuses just the same and which an
 * upload or an archive extraction produces.
 */
function mediamtxTrouble(): "missing" | "not-executable" | null {
  try {
    fs.accessSync(BIN.mediamtx, fs.constants.X_OK);
    return null;
  } catch {
    return fs.existsSync(BIN.mediamtx) ? "not-executable" : "missing";
  }
}

/**
 * The video ingest as an Environment roll call shows it — the same shape as the
 * audio engines (`engineReport` in src/lib/streams.ts), built here because this
 * module is where the binary path lives. Both admin screens list it next to the
 * audio engines so "what serves a station" is answered in one place, whichever
 * kind of station it is.
 */
export function videoEngineReport(): EngineReport {
  const trouble = mediamtxTrouble();
  return {
    id: VIDEO_ENGINE.id,
    label: VIDEO_ENGINE.label,
    present: trouble === null,
    trouble,
    binary: BIN.mediamtx,
    needs: VIDEO_ENGINE.needs,
  };
}

/** Publish path for a station — what the DJ puts in OBS as the stream key. */
export function publishPathFor(streamKey: string): string {
  return videoPathFor(streamKey);
}

export function newStreamKey(): string {
  return randomBytes(24).toString("base64url");
}

/**
 * MediaMTX path for a station — which IS its stream key.
 *
 * DJs publish with OBS, which only offers a "Server" and a "Stream key" field.
 * Making the unguessable key the path itself means the DJ pastes the server
 * once and the per-station key per show, with no username/password fields and
 * nothing to get wrong. The ingest config grants publish rights only on paths
 * that exactly match a current station key, so every other path is refused.
 */
export function videoPathFor(stationKey: string): string {
  return `lss-${stationKey}`;
}

export function hlsBaseUrl(): string {
  return `http://127.0.0.1:${HLS_PORT}`;
}

function apiBaseUrl(): string {
  return `http://127.0.0.1:${API_PORT}`;
}

// ---------------------------------------------------------------------------
// Config generation
// ---------------------------------------------------------------------------

/**
 * Build mediamtx.yml for every video station.
 *
 * A station's stream key is its MediaMTX path, and publish rights are granted
 * only on paths that exactly match a current station key (regex-anchored).
 * Anonymous clients keep read/playback on every path, so viewers need no
 * credentials while nobody can hijack a broadcast without a valid key.
 */
export async function buildConfig(): Promise<string> {
  const rows = await db()
    .select({ id: stations.id, name: stations.name, streamKey: stations.streamKey })
    .from(stations)
    .where(eq(stations.kind, "video"));

  fs.mkdirSync(INGRESS_DIR, { recursive: true });

  const lines: string[] = [
    "# LetsStreamIt live-video ingest — generated by the panel. Do not edit by hand.",
    "logLevel: info",
    "logDestinations: [stdout]",
    "",
    "# Only loopback needs the control API; the panel polls it for status.",
    "api: true",
    `apiAddress: 127.0.0.1:${API_PORT}`,
    "",
    "# RTMP ingest is the one public media port: DJs publish here from OBS.",
    "rtmp: true",
    `rtmpAddress: :${RTMP_PORT}`,
    "",
    "# HLS output is loopback-only; the panel proxies it to viewers.",
    "hls: true",
    `hlsAddress: 127.0.0.1:${HLS_PORT}`,
    'hlsAllowOrigins: ["*"]',
    "hlsAlwaysRemux: true",
    "hlsVariant: lowLatency",
    // lowLatency requires at least 7 segments — the server refuses to start below that.
    "hlsSegmentCount: 7",
    "hlsSegmentDuration: 1s",
    "hlsPartDuration: 200ms",
    "",
    "# WebRTC/MoQ would need public UDP and extra ports; HLS alone keeps the",
    "# exposed port list to RTMP plus the panel's own web port.",
    "webrtc: false",
    "moq: false",
    "srt: false",
    "rtsp: false",
    "playback: false",
    "metrics: false",
    "",
    "authMethod: internal",
    "authInternalUsers:",
    "# Viewers: read only, no publish.",
    "- user: any",
    "  pass:",
    "  ips: []",
    "  permissions:",
    "  - action: read",
    "    path:",
    "  - action: playback",
    "    path:",
  ];

  // Publishing is allowed only on the exact paths of current station keys.
  for (const row of rows) {
    if (!row.streamKey) continue;
    lines.push(
      `  - action: publish`,
      `    path: "~^${videoPathFor(row.streamKey).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$"`
    );
  }

  lines.push(
    "# The panel polls the control API from loopback to read live status.",
    "- user: any",
    "  pass:",
    '  ips: ["127.0.0.1", "::1"]',
    "  permissions:",
    "  - action: api",
    "  - action: metrics"
  );

  lines.push(
    "",
    "paths:",
    "  all_others:",
    "    source: publisher",
    ""
  );

  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Process control
// ---------------------------------------------------------------------------

function alive(pid: number | undefined): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function readPid(): number | undefined {
  try {
    const pid = Number(fs.readFileSync(PID_FILE, "utf8").trim());
    return Number.isFinite(pid) && pid > 0 ? pid : undefined;
  } catch {
    return undefined;
  }
}

export function ingestRunning(): boolean {
  const child = globalVt.__lsiIngest;
  if (child && child.pid && alive(child.pid)) return true;
  return alive(readPid());
}

/**
 * Write the generated config, but only when it actually changed.
 *
 * The write is atomic (temp file + rename) because MediaMTX watches this file
 * and reloads it — a partially written file could be read mid-write.
 */
function writeConfigIfChanged(yaml: string): boolean {
  let current = "";
  try {
    current = fs.readFileSync(CONF_FILE, "utf8");
  } catch {
    /* first run */
  }
  if (current === yaml) return false;
  fs.mkdirSync(INGRESS_DIR, { recursive: true });
  const tmp = `${CONF_FILE}.tmp`;
  fs.writeFileSync(tmp, yaml);
  fs.renameSync(tmp, CONF_FILE);
  return true;
}

function spawnIngest(): void {
  fs.mkdirSync(path.join(INGRESS_DIR, "logs"), { recursive: true });
  const fd = fs.openSync(LOG_FILE, "a");
  const child = spawn(BIN.mediamtx, [CONF_FILE], {
    cwd: INGRESS_DIR,
    detached: true,
    stdio: ["ignore", fd, fd],
    env: process.env,
  });
  child.unref();
  globalVt.__lsiIngest = child;
  if (child.pid) {
    try {
      fs.writeFileSync(PID_FILE, String(child.pid));
    } catch {
      /* ignore */
    }
  }
}

/**
 * Make sure the ingest server is running with an up-to-date config.
 *
 * A status poll from the UI is a no-op. When the config does change (a video
 * station created, deleted or its key rotated) the file is rewritten and
 * MediaMTX picks it up with its own file watcher — deliberately no restart,
 * because restarting would cut off whatever is on air. The explicit
 * "Restart ingest server" action is available when a restart is wanted.
 */
export async function ensureIngest(): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!videoAvailabilities().mediamtx) {
    return {
      ok: false,
      error:
        "MediaMTX is not installed on this server. Run the installer or place the mediamtx binary at " +
        BIN.mediamtx +
        " (MEDIAMTX_BIN overrides the path).",
    };
  }
  writeConfigIfChanged(await buildConfig());
  if (!ingestRunning()) spawnIngest();
  return { ok: true };
}

export async function restartIngest(): Promise<void> {
  const pid = globalVt.__lsiIngest?.pid ?? readPid();
  if (pid && alive(pid)) {
    try {
      process.kill(-pid, "SIGTERM");
    } catch {
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        /* gone */
      }
    }
  }
  try {
    fs.rmSync(PID_FILE, { force: true });
  } catch {
    /* ignore */
  }
  await new Promise((r) => setTimeout(r, 400));
  spawnIngest();
}

export function stopIngest(): void {
  const pid = globalVt.__lsiIngest?.pid ?? readPid();
  if (pid && alive(pid)) {
    try {
      process.kill(-pid, "SIGTERM");
    } catch {
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        /* gone */
      }
    }
  }
  try {
    fs.rmSync(PID_FILE, { force: true });
  } catch {
    /* ignore */
  }
  globalVt.__lsiIngest = undefined;
}

// ---------------------------------------------------------------------------
// Control API (status + viewer counts)
// ---------------------------------------------------------------------------

export type VideoStatus = {
  live: boolean;
  viewers: number;
  width: number | null;
  height: number | null;
  publisher: string | null;
  ingestUp: boolean;
};

const OFFLINE: VideoStatus = {
  live: false,
  viewers: 0,
  width: null,
  height: null,
  publisher: null,
  ingestUp: false,
};

/**
 * Ask the ingest server about a path. `GET /v3/paths/get/{name}` answers with
 * `ready`, `readers[]` and `tracks2[]` (per MediaMTX's OpenAPI spec).
 */
export async function videoStatus(streamKey: string | null): Promise<VideoStatus> {
  if (!streamKey) return OFFLINE;
  if (!videoAvailabilities().mediamtx) return OFFLINE;
  const name = videoPathFor(streamKey);
  try {
    const res = await fetch(`${apiBaseUrl()}/v3/paths/get/${encodeURIComponent(name)}`, {
      signal: AbortSignal.timeout(2500),
      cache: "no-store",
    });
    if (!res.ok) return { ...OFFLINE, ingestUp: res.status !== 400 };
    const data = (await res.json()) as {
      ready?: boolean;
      source?: { id?: string; type?: string } | null;
      readers?: unknown[];
      tracks2?: { codec?: string; codecProps?: Record<string, unknown> | null }[];
    };
    let width: number | null = null;
    let height: number | null = null;
    for (const t of data.tracks2 ?? []) {
      if (!t.codec || !/^(H264|H265|VP9|AV1)$/.test(t.codec)) continue;
      const props = (t.codecProps ?? {}) as { width?: unknown; height?: unknown };
      if (typeof props.width === "number") width = props.width;
      if (typeof props.height === "number") height = props.height;
      break;
    }
    return {
      live: !!data.ready,
      viewers: Array.isArray(data.readers) ? data.readers.length : 0,
      width,
      height,
      publisher: data.source?.id ?? null,
      ingestUp: true,
    };
  } catch {
    return OFFLINE;
  }
}

// ---------------------------------------------------------------------------
// HLS proxying helpers
// ---------------------------------------------------------------------------

export function hlsUrlFor(streamKey: string): string {
  return `${hlsBaseUrl()}/${videoPathFor(streamKey)}/index.m3u8`;
}

/**
 * HLS manifests reference their segments by relative URI. The panel proxies
 * every file, so each URI is rewritten to an absolute panel URL. The rules
 * live in ./hls (dependency-free, independently tested).
 */
export function rewritePlaylist(
  body: string,
  stationId: string,
  streamKey: string,
  dir: string
): string {
  return rewriteHlsPlaylist(body, { stationId, stationPath: videoPathFor(streamKey), dir });
}

/** Public, proxied HLS entry point for a station (what players load). */
export function hlsPlaybackUrl(stationId: string): string {
  return proxyUrlFor(stationId, "index.m3u8");
}

// ---------------------------------------------------------------------------
// ffmpeg test signal
//
// Lets anyone prove the video path end-to-end (ingest -> HLS -> player)
// without a camera or OBS: a generated pattern is published to the station's
// own RTMP path using that station's stream key.
// ---------------------------------------------------------------------------

const testPidFile = (stationId: string) => path.join(stationDir(stationId), "videosig.pid");

export function testSignalRunning(stationId: string): boolean {
  return alive(readPidAt(testPidFile(stationId)));
}

function readPidAt(file: string): number | undefined {
  try {
    const pid = Number(fs.readFileSync(file, "utf8").trim());
    return Number.isFinite(pid) && pid > 0 ? pid : undefined;
  } catch {
    return undefined;
  }
}

export function stopTestSignal(stationId: string): void {
  const pid = readPidAt(testPidFile(stationId));
  if (pid && alive(pid)) {
    try {
      process.kill(-pid, "SIGTERM");
    } catch {
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        /* gone */
      }
    }
  }
  try {
    fs.rmSync(testPidFile(stationId), { force: true });
  } catch {
    /* ignore */
  }
}

export function startTestSignal(
  stationId: string,
  streamKey: string
): { ok: true } | { ok: false; error: string } {
  if (!videoAvailabilities().ffmpeg) {
    return {
      ok: false,
      error: `ffmpeg is not installed on this server (expected at ${BIN.ffmpeg}).`,
    };
  }
  stopTestSignal(stationId);
  const target = `rtmp://127.0.0.1:${RTMP_PORT}/${videoPathFor(streamKey)}`;
  const dir = stationDir(stationId);
  fs.mkdirSync(path.join(dir, "logs"), { recursive: true });
  const fd = fs.openSync(path.join(dir, "logs", "videosig.log"), "a");
  const child = spawn(
    BIN.ffmpeg,
    [
      "-hide_banner",
      "-loglevel", "warning",
      "-re",
      "-f", "lavfi",
      "-i", "testsrc2=size=1280x720:rate=30",
      "-f", "lavfi",
      "-i", "sine=frequency=440:sample_rate=48000",
      "-c:v", "libx264",
      "-preset", "veryfast",
      "-tune", "zerolatency",
      "-pix_fmt", "yuv420p",
      "-g", "60",
      "-b:v", "2500k",
      "-c:a", "aac",
      "-b:a", "128k",
      "-ar", "48000",
      "-f", "flv",
      target,
    ],
    { cwd: dir, detached: true, stdio: ["ignore", fd, fd], env: process.env }
  );
  child.unref();
  if (child.pid) {
    try {
      fs.writeFileSync(testPidFile(stationId), String(child.pid));
    } catch {
      /* ignore */
    }
  }
  return { ok: true };
}

export function ingestLogTail(lines = 40): string | null {
  try {
    return fs
      .readFileSync(LOG_FILE, "utf8")
      .split("\n")
      .filter(Boolean)
      .slice(-lines)
      .join("\n");
  } catch {
    return null;
  }
}
