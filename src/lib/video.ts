import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { db } from "./db";
import { stations } from "./schema";
import { RUNTIME_ROOT, stationDir } from "./streams";
import { spawnCapped } from "./engine-limits";
import { rewritePlaylist as rewriteHlsPlaylist, proxyUrlFor } from "./hls";
import {
  buildOverlayFilter,
  getOverlaySettings,
  isOverlayStreamKey,
  overlayFontFile,
  overlayStationForStreamKey,
  overlayTextPath,
  refreshOverlayText,
} from "./video-overlay";
import {
  VIDEO_ENGINE,
  VIDEO_ENGINES,
  normalizeVideoEngine,
  type EngineReport,
  type EngineStatus,
  type VideoEngineId,
} from "./engines";

// ---------------------------------------------------------------------------
// Live video (RTMP ingest -> HLS playback)
//
// DJs publish with OBS to the RTMP listener. Four servers can be that listener:
//
//   - MediaMTX, a single static Go binary whose YAML is generated for the
//     current station keys and whose control API reports readers;
//   - SRS, the Simple Realtime Server, whose config is static and whose
//     on_publish hook asks the panel whether a stream key is current;
  //   - Red5 Pro, the licensed Java server, whose round-trip validator asks the
//     panel about each publish and whose HLS plugin writes the playlist;
//   - Red5 Free, the open-source RTMP-only Red5 server. It has no HLS output,
//     so the panel runs an ffmpeg bridge that copies each station's RTMP stream
//     into an HLS playlist on local disk and serves it through the same proxy;
//   - NGINX RTMP, nginx with the RTMP module, whose on_publish hook asks the
//     panel and whose HLS module writes the playlist.
//
// All write HLS, and the panel proxies that HLS through its own origin so
// playback is same-origin HTTPS with no extra public port and no mixed-content
// blocks. The engine is stored per station (`stations.engine`), so one panel can
// run them at once on separate RTMP ports.
// ---------------------------------------------------------------------------

export type VideoEngine = VideoEngineId;

export const RED5_HOME = process.env.RED5_HOME || "/usr/local/red5pro";
export const RED5_FREE_HOME = process.env.RED5_FREE_HOME || "/opt/red5";
export const BIN = {
  mediamtx: process.env.MEDIAMTX_BIN || "/usr/local/bin/mediamtx",
  srs: process.env.SRS_BIN || "/usr/local/bin/srs",
  // Red5 Pro is a directory, not a single binary: red5.sh must run with its
  // distribution as the working directory so conf/ and webapps/ are found.
  red5: process.env.RED5_BIN || path.join(RED5_HOME, "red5.sh"),
  // Red5 Free is also a directory. It is deliberately separate from Red5 Pro
  // so an operator can run both, and so the free engine never needs a licence.
  red5free: process.env.RED5_FREE_BIN || path.join(RED5_FREE_HOME, "red5.sh"),
  nginx: process.env.NGINX_BIN || "/usr/sbin/nginx",
  ffmpeg: process.env.FFMPEG_BIN || "/usr/bin/ffmpeg",
};

/** MediaMTX's public RTMP ingest. Kept as `RTMP_PORT` for older callers. */
export const RTMP_PORT = Number(process.env.VIDEO_RTMP_PORT || 1935);

/**
 * MediaMTX's SRT ingest — one UDP listener beside the RTMP one.
 *
 * SRT carries the same MPEG-TS a DJ's encoder already produces, with a
 * retransmission mechanism that RTMP lacks, so a domestic uplink that drops
 * packets keeps its picture instead of freezing. It is a second protocol on the
 * ingest that is already installed, not another server: MediaMTX answers both
 * on the same stream paths, which is why no extra config, engine or panel state
 * is needed for it.
 */
export const SRT_PORT = Number(process.env.VIDEO_SRT_PORT || 8890);
export const HLS_PORT = Number(process.env.VIDEO_HLS_PORT || 8888);
export const API_PORT = Number(process.env.VIDEO_API_PORT || 9997);

/** SRS's public RTMP ingest and its loopback HLS/API listeners. */
export const SRS_RTMP_PORT = Number(process.env.SRS_RTMP_PORT || 1936);
export const SRS_HLS_PORT = Number(process.env.SRS_HLS_PORT || 8088);
export const SRS_API_PORT = Number(process.env.SRS_API_PORT || 1985);

/** Red5 Pro's public RTMP ingest and its loopback HTTP/HLS/API listener. */
export const RED5_RTMP_PORT = Number(process.env.RED5_RTMP_PORT || 1937);
export const RED5_HTTP_PORT = Number(process.env.RED5_HTTP_PORT || 5081);

/**
 * Red5 Free (the open-source Red5 server) is RTMP-only. Its HTTP listener is
 * kept loopback-only because the panel does not use it for playback; ffmpeg
 * reads the RTMP stream and writes HLS for the panel's proxy instead.
 */
export const RED5_FREE_RTMP_PORT = Number(process.env.RED5_FREE_RTMP_PORT || 1939);
export const RED5_FREE_HTTP_PORT = Number(process.env.RED5_FREE_HTTP_PORT || 5082);

/** NGINX RTMP's public ingest and the loopback HTTP listener serving its HLS. */
export const NGINX_RTMP_PORT = Number(process.env.NGINX_RTMP_PORT || 1938);
export const NGINX_HLS_PORT = Number(process.env.NGINX_HLS_PORT || 8089);

const INGRESS_DIR = path.join(RUNTIME_ROOT, "ingress");
const SRS_HLS_DIR = path.join(INGRESS_DIR, "srs-hls");
const SRS_SECRET_FILE = path.join(INGRESS_DIR, "srs-hook.secret");
const RED5_SECRET_FILE = path.join(INGRESS_DIR, "red5-hook.secret");
const RED5_API_SECRET_FILE = path.join(INGRESS_DIR, "red5-api.secret");
const RED5_APP_DIR = path.join(RED5_HOME, "webapps", "live");
const RED5_WEB_XML = path.join(RED5_APP_DIR, "WEB-INF", "red5-web.xml");
const RED5_WEB_PROPERTIES = path.join(RED5_APP_DIR, "WEB-INF", "red5-web.properties");
const RED5_API_PROPERTIES = path.join(
  RED5_HOME,
  "webapps",
  "api",
  "WEB-INF",
  "red5-web.properties"
);
const RED5_HOSTS_FILE = path.join(
  RED5_HOME,
  "webapps",
  "api",
  "WEB-INF",
  "security",
  "hosts.txt"
);
const RED5_CONF_FILE = path.join(RED5_HOME, "conf", "red5.properties");
const RED5_LICENSE_FILE = path.join(RED5_HOME, "LICENSE.KEY");
const RED5_FREE_CONF_FILE = path.join(RED5_FREE_HOME, "conf", "red5.properties");
const RED5_FREE_LIVE_DIR = path.join(RED5_FREE_HOME, "webapps", "live");
const RED5_FREE_HLS_DIR = path.join(INGRESS_DIR, "red5free-hls");
const NGINX_HLS_DIR = path.join(INGRESS_DIR, "nginx-hls");
const NGINX_TMP_DIR = path.join(INGRESS_DIR, "nginx-tmp");
const NGINX_SECRET_FILE = path.join(INGRESS_DIR, "nginx-hook.secret");
const NGINX_MASTER_PID_FILE = path.join(INGRESS_DIR, "nginx.master.pid");
// The distro packages install the RTMP module here; NGINX_RTMP_MODULE can name
// a different .so (an Nginx Plus module, or a hand-built one). A compiled-in
// module needs no load_module line at all.
const NGINX_MODULE_CANDIDATES = [
  "/usr/lib/nginx/modules/ngx_rtmp_module.so",
  "/usr/lib64/nginx/modules/ngx_rtmp_module.so",
  "/usr/share/nginx/modules/ngx_rtmp_module.so",
  "/etc/nginx/modules/ngx_rtmp_module.so",
  "/usr/local/nginx/modules/ngx_rtmp_module.so",
];

type EnginePaths = {
  binary: string;
  rtmpPort: number;
  hlsPort: number;
  apiPort: number;
  pidFile: string;
  logFile: string;
  /** The panel-generated config; Red5 Pro owns its own conf/ tree. */
  confFile?: string;
};

function enginePaths(engine: VideoEngine): EnginePaths {
  if (engine === "nginx") {
    return {
      binary: BIN.nginx,
      rtmpPort: NGINX_RTMP_PORT,
      hlsPort: NGINX_HLS_PORT,
      // No query API: live state is read from the HLS manifest.
      apiPort: 0,
      pidFile: path.join(INGRESS_DIR, "nginx.pid"),
      logFile: path.join(INGRESS_DIR, "nginx.log"),
      confFile: path.join(INGRESS_DIR, "nginx.conf"),
    };
  }
  if (engine === "red5") {
    return {
      binary: BIN.red5,
      rtmpPort: RED5_RTMP_PORT,
      // Red5 serves HLS and its control API from the same HTTP listener.
      hlsPort: RED5_HTTP_PORT,
      apiPort: RED5_HTTP_PORT,
      pidFile: path.join(INGRESS_DIR, "red5.pid"),
      logFile: path.join(INGRESS_DIR, "red5.log"),
    };
  }
  if (engine === "red5free") {
    return {
      binary: BIN.red5free,
      rtmpPort: RED5_FREE_RTMP_PORT,
      // There is no HLS listener in free Red5; the panel's ffmpeg bridge writes
      // to RED5_FREE_HLS_DIR. Zero keeps callers from mistaking its HTTP port
      // for a playback origin.
      hlsPort: 0,
      apiPort: 0,
      pidFile: path.join(INGRESS_DIR, "red5free.pid"),
      logFile: path.join(INGRESS_DIR, "red5free.log"),
    };
  }
  if (engine === "srs") {
    return {
      binary: BIN.srs,
      rtmpPort: SRS_RTMP_PORT,
      hlsPort: SRS_HLS_PORT,
      apiPort: SRS_API_PORT,
      pidFile: path.join(INGRESS_DIR, "srs.pid"),
      logFile: path.join(INGRESS_DIR, "srs.log"),
      confFile: path.join(INGRESS_DIR, "srs.conf"),
    };
  }
  return {
    binary: BIN.mediamtx,
    rtmpPort: RTMP_PORT,
    hlsPort: HLS_PORT,
    apiPort: API_PORT,
    pidFile: path.join(INGRESS_DIR, "mediamtx.pid"),
    logFile: path.join(INGRESS_DIR, "mediamtx.log"),
    confFile: path.join(INGRESS_DIR, "mediamtx.yml"),
  };
}

/** In-process handles, one per shared video ingest. */
const globalVt = globalThis as unknown as {
  __lsiIngest?: Partial<Record<VideoEngine, ChildProcess>>;
  /** Last ffmpeg HLS-bridge attempt per Red5 Free stream key. */
  __lsiRed5FreeHlsAt?: Record<string, number>;
  /** Last overlay-bridge attempt per stream key (lower third on live video). */
  __lsiOverlayHlsAt?: Record<string, number>;
};

function nginxModulePath(): string | null {
  const explicit = process.env.NGINX_RTMP_MODULE;
  if (explicit && fs.existsSync(explicit)) return explicit;
  return NGINX_MODULE_CANDIDATES.find((file) => fs.existsSync(file)) ?? null;
}

let nginxCompiledRtmp: boolean | undefined;

/** Whether this nginx can load the RTMP module, dynamically or compiled in. */
function nginxHasRtmp(): boolean {
  if (nginxModulePath()) return true;
  if (nginxCompiledRtmp !== undefined) return nginxCompiledRtmp;
  try {
    // `nginx -V` writes its configure arguments to stderr. This runs once per
    // process; a distro module is found above without starting nginx at all.
    const probe = spawnSync(/* turbopackIgnore: true */ BIN.nginx, ["-V"], {
      encoding: "utf8",
      timeout: 2500,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const text = `${probe.stdout ?? ""}\n${probe.stderr ?? ""}`;
    nginxCompiledRtmp = /--(?:add|with)-(?:dynamic-)?module=\S*rtmp|nginx-rtmp/i.test(text);
  } catch {
    nginxCompiledRtmp = false;
  }
  return nginxCompiledRtmp;
}

function nginxUsable(): boolean {
  return nginxConfigIssue() === null;
}

function nginxConfigIssue(): string | null {
  if (!fs.existsSync(/* turbopackIgnore: true */ BIN.nginx)) {
    return `nginx is not installed at ${BIN.nginx}. Install nginx and its RTMP module (NGINX_BIN picks another binary).`;
  }
  try {
    fs.accessSync(BIN.nginx, fs.constants.X_OK);
  } catch {
    return `${BIN.nginx} is not executable. Run chmod +x on nginx.`;
  }
  if (!nginxHasRtmp()) {
    return `nginx at ${BIN.nginx} has no RTMP module. Install libnginx-mod-rtmp (Debian/Ubuntu), nginx-mod-rtmp (RHEL/Alpine), or set NGINX_RTMP_MODULE to the module .so.`;
  }
  return null;
}

function red5Usable(): boolean {
  return red5ConfigIssue() === null;
}

function red5FreeUsable(): boolean {
  return red5FreeConfigIssue() === null;
}

export function videoAvailable(engine: VideoEngine): boolean {
  if (engine === "red5") return red5Usable();
  if (engine === "red5free") return red5FreeUsable();
  if (engine === "nginx") return nginxUsable();
  return fs.existsSync(/* turbopackIgnore: true */ engine === "srs" ? BIN.srs : BIN.mediamtx);
}

export function videoAvailabilities(): {
  mediamtx: boolean;
  srs: boolean;
  red5: boolean;
  red5free: boolean;
  nginx: boolean;
  ffmpeg: boolean;
} {
  return {
    mediamtx: videoAvailable("mediamtx"),
    srs: videoAvailable("srs"),
    red5: videoAvailable("red5"),
    red5free: videoAvailable("red5free"),
    nginx: videoAvailable("nginx"),
    ffmpeg: fs.existsSync(/* turbopackIgnore: true */ BIN.ffmpeg),
  };
}

/**
 * Why a binary would not run — the same two states the audio engines report
 * (`engineTrouble` in src/lib/streams.ts): absent, or present without its
 * executable bit, which `spawn` refuses just the same and which an upload or an
 * archive extraction produces.
 */
function binaryTrouble(binary: string): "missing" | "not-executable" | null {
  try {
    fs.accessSync(binary, fs.constants.X_OK);
    return null;
  } catch {
    try {
      return fs.existsSync(binary) ? "not-executable" : "missing";
    } catch {
      // Same rule as the audio probe: an unreadable filesystem must not break
      // the page that is reporting engine availability.
      return "missing";
    }
  }
}

function info(engine: VideoEngine) {
  return VIDEO_ENGINES.find((one) => one.id === engine) ?? VIDEO_ENGINE;
}

/**
 * The video ingests as the Environment roll call shows them — the same shape as
 * the audio engines (`engineReport` in src/lib/streams.ts), built here because
 * this module is where the binary paths live.
 */
export function videoEngineStatus(engine: VideoEngine = VIDEO_ENGINE.id): EngineStatus {
  const paths = enginePaths(engine);
  const trouble = binaryTrouble(paths.binary);
  return {
    id: engine,
    label: info(engine).label,
    // Red5 Pro is only usable with its live webapp and conf/ tree beside the
    // start script; nginx only with its RTMP module. A bare binary is not enough.
    present: trouble === null && videoAvailable(engine),
    trouble,
    binary: paths.binary,
  };
}

export function videoEngineStatuses(): EngineStatus[] {
  return VIDEO_ENGINES.map((one) => videoEngineStatus(one.id));
}

export function videoEngineReport(engine: VideoEngine = VIDEO_ENGINE.id): EngineReport {
  return { ...videoEngineStatus(engine), needs: info(engine).needs };
}

export function videoEngineReports(): EngineReport[] {
  return VIDEO_ENGINES.map((one) => videoEngineReport(one.id));
}

export function rtmpPortFor(engine: VideoEngine = VIDEO_ENGINE.id): number {
  return enginePaths(engine).rtmpPort;
}

/**
 * The SRT publish port, or 0 for an engine that has none.
 *
 * Only MediaMTX speaks SRT (the encoder-facing half of it); the other ingests
 * publish over RTMP alone. Returning 0 lets the station page leave the SRT row
 * out instead of printing a URL nothing answers.
 */
export function srtPortFor(engine: VideoEngine = VIDEO_ENGINE.id): number {
  return normalizeVideoEngine(engine) === "mediamtx" ? SRT_PORT : 0;
}

export function newStreamKey(): string {
  return randomBytes(24).toString("base64url");
}

/**
 * The path/app name for a station — which IS its stream key.
 *
 * DJs publish with OBS, which only offers a "Server" and a "Stream key" field.
 * Making the unguessable key the path itself means the DJ pastes the server
 * once and the per-station key per show, with no username/password fields and
 * nothing to get wrong. MediaMTX grants publish rights only on paths that
 * exactly match a current key; SRS asks the panel's on_publish hook.
 */
export function videoPathFor(stationKey: string): string {
  return `lss-${stationKey}`;
}

export function hlsBaseUrl(engine: VideoEngine = VIDEO_ENGINE.id): string {
  // Free Red5 has no HLS HTTP origin; its bridge is read from disk by the
  // panel's video route. Returning an empty URL makes an accidental fetch fail
  // immediately instead of calling a non-existent listener on port 0.
  if (engine === "red5free") return "";
  return `http://127.0.0.1:${enginePaths(engine).hlsPort}`;
}

/**
 * Extra RTMP connection parameters an encoder must put on the app URL. Red5
 * Pro's simple-auth plugin requires a username and password before it will even
 * reach the round-trip validator; the other ingests accept the stream key alone.
 */
export function rtmpQueryFor(engine: VideoEngine = VIDEO_ENGINE.id): string {
  if (engine !== "red5") return "";
  return `username=${encodeURIComponent(RED5_PUBLISH_USER)}&password=${encodeURIComponent(
    red5HookSecret()
  )}`;
}

function apiBaseUrl(engine: VideoEngine = VIDEO_ENGINE.id): string {
  return `http://127.0.0.1:${enginePaths(engine).apiPort}`;
}

function panelPort(): number {
  return Number(process.env.PANEL_PORT || process.env.PORT || 3000);
}

/** A 0600 shared secret beside the ingest config, or the named env override. */
function secretFile(file: string, env?: string): string {
  if (env && process.env[env]) return process.env[env] as string;
  fs.mkdirSync(INGRESS_DIR, { recursive: true });
  try {
    const existing = fs.readFileSync(/* turbopackIgnore: true */ file, "utf8").trim();
    if (existing) {
      try {
        fs.chmodSync(file, 0o600);
      } catch {
        /* best effort */
      }
      return existing;
    }
  } catch {
    /* first use */
  }
  const secret = randomBytes(32).toString("base64url");
  fs.writeFileSync(file, secret, { mode: 0o600 });
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    /* best effort */
  }
  return secret;
}

// ---------------------------------------------------------------------------
// SRS publish authentication
// ---------------------------------------------------------------------------

/**
 * The shared secret in SRS's on_publish URL. It is created on first use and
 * kept beside the ingest config (mode 0600), so a panel restart does not
 * invalidate the running server's hook URL. `SRS_HOOK_SECRET` overrides it.
 */
export function srsHookSecret(): string {
  return secretFile(SRS_SECRET_FILE, "SRS_HOOK_SECRET");
}

function sameSecret(given: string, expected: string): boolean {
  if (!given || !expected) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Is this stream name one of the panel's current stations on `engine`? */
async function streamPublishAllowed(engine: VideoEngine, stream: string): Promise<boolean> {
  const rows = await db()
    .select({ streamKey: stations.streamKey })
    .from(stations)
    .where(and(eq(stations.kind, "video"), eq(stations.engine, engine)));
  return rows.some((row) => row.streamKey && videoPathFor(row.streamKey) === stream);
}

export type SrsPublishHook = {
  action?: unknown;
  app?: unknown;
  stream?: unknown;
};

/**
 * Answer SRS's on_publish hook: is this stream one of this panel's current SRS
 * video stations? The hook runs on every publish, so rotating a key takes
 * effect on the next connection without rewriting or restarting SRS.
 */
export async function srsPublishAllowed(token: string, body: SrsPublishHook): Promise<boolean> {
  if (!sameSecret(token, srsHookSecret())) return false;
  if (body.action !== "on_publish") return false;
  if (body.app !== undefined && body.app !== "live") return false;
  if (typeof body.stream !== "string" || !body.stream) return false;
  return streamPublishAllowed("srs", body.stream);
}

// ---------------------------------------------------------------------------
// NGINX RTMP publish authentication
// ---------------------------------------------------------------------------

export type NginxPublishHook = {
  app?: unknown;
  name?: unknown;
};

/** The shared secret in nginx's on_publish URL, created on first use. */
export function nginxHookSecret(): string {
  return secretFile(NGINX_SECRET_FILE, "NGINX_HOOK_SECRET");
}

/**
 * Answer nginx-rtmp's on_publish hook. nginx sends a form body (`app=live`,
 * `name=lss-…`) and allows the publish only on a 2xx response. The stream name
 * is checked against the current nginx video stations, so rotating a key takes
 * effect on the next connection without rewriting the nginx config.
 */
export async function nginxPublishAllowed(
  token: string,
  body: NginxPublishHook
): Promise<boolean> {
  if (!sameSecret(token, nginxHookSecret())) return false;
  if (body.app !== undefined && body.app !== "live") return false;
  if (typeof body.name !== "string" || !body.name) return false;
  return streamPublishAllowed("nginx", body.name);
}

// ---------------------------------------------------------------------------
// Red5 Pro publish authentication and configuration
// ---------------------------------------------------------------------------

/**
 * Red5 Pro's round-trip validator sends every publish to a remote endpoint.
 * The endpoint is loopback-only and token-gated; the stream key is the
 * unguessable publish path, exactly as it is for the other two ingests.
 *
 * The username/password in this body are Red5's required RTMP connection
 * arguments, not per-station credentials. They are shown in the station's OBS
 * settings and are deliberately not checked here: the current stream key is the
 * publisher's credential.
 */
export type Red5AuthHook = {
  type?: unknown;
  streamID?: unknown;
};

export function red5HookSecret(): string {
  return secretFile(RED5_SECRET_FILE, "RED5_HOOK_SECRET");
}

export function red5ApiToken(): string {
  return secretFile(RED5_API_SECRET_FILE, "RED5_API_TOKEN");
}

/** The RTMP username Red5's simple-auth plugin expects in OBS's Server URL. */
export const RED5_PUBLISH_USER = "lss";

export async function red5PublishAllowed(token: string, body: Red5AuthHook): Promise<boolean> {
  if (!sameSecret(token, red5HookSecret())) return false;
  if (body.type !== "publisher") return false;
  if (typeof body.streamID !== "string" || !body.streamID) return false;
  // Red5 sends the bare stream name in streamID; the `live` app is implicit.
  return streamPublishAllowed("red5", body.streamID);
}

export function red5InvalidateAllowed(token: string): boolean {
  return sameSecret(token, red5HookSecret());
}

function setProperty(text: string, key: string, value: string): string {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const line = `${key}=${value}`;
  const existing = new RegExp(`^\\s*${escaped}\\s*=.*$`, "m");
  if (existing.test(text)) return text.replace(existing, line);
  return `${text.replace(/\s*$/, "")}\n${line}\n`;
}

function writeIfChanged(file: string, text: string): boolean {
  let current = "";
  try {
    current = fs.readFileSync(file, "utf8");
  } catch {
    /* first write */
  }
  if (current === text) {
    try {
      fs.chmodSync(file, 0o600);
    } catch {
      /* best effort */
    }
    return false;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, { mode: 0o600 });
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    /* best effort */
  }
  return true;
}

function red5ConfigIssue(): string | null {
  if (!fs.existsSync(/* turbopackIgnore: true */ BIN.red5)) {
    return `Red5 Pro is not installed at ${BIN.red5}. Install the licensed Red5 Pro distribution at ${RED5_HOME} (or set RED5_HOME / RED5_BIN).`;
  }
  try {
    fs.accessSync(BIN.red5, fs.constants.X_OK);
  } catch {
    return `${BIN.red5} is not executable. Run chmod +x on Red5 Pro's red5.sh.`;
  }
  if (!fs.existsSync(RED5_LICENSE_FILE)) {
    return `Red5 Pro is missing LICENSE.KEY under ${RED5_HOME}. Copy the licence file from your red5.net account there before starting a Red5 station.`;
  }
  for (const [file, what] of [
    [RED5_CONF_FILE, "conf/red5.properties"],
    [RED5_WEB_XML, "webapps/live/WEB-INF/red5-web.xml"],
    [RED5_WEB_PROPERTIES, "webapps/live/WEB-INF/red5-web.properties"],
  ] as const) {
    if (!fs.existsSync(/* turbopackIgnore: true */ file)) {
      return `Red5 Pro is missing ${what} under ${RED5_HOME}. This panel needs the licensed Red5 Pro distribution with its live and HLS applications included.`;
    }
  }
  return null;
}

/**
 * Point a licensed Red5 Pro installation at the panel: RTMP on its own port,
 * loopback HTTP for HLS/API, and the simple-auth round-trip beans that ask this
 * panel before every publish. The edits are idempotent and only touch the files
 * Red5's own installation guide changes for the same setup.
 */
function configureRed5(): boolean {
  const issue = red5ConfigIssue();
  if (issue) throw new Error(issue);
  let changed = false;
  const update = (file: string, edit: (text: string) => string) => {
    if (!fs.existsSync(file)) return;
    try {
      const before = fs.readFileSync(file, "utf8");
      const after = edit(before);
      if (writeIfChanged(file, after)) changed = true;
    } catch (err) {
      throw new Error(`Could not update ${file}: ${(err as Error).message}`);
    }
  };

  update(RED5_CONF_FILE, (text) => {
    let next = setProperty(text, "rtmp.port", String(RED5_RTMP_PORT));
    next = setProperty(next, "http.port", String(RED5_HTTP_PORT));
    // HLS and the control API are consumed by the panel over loopback; RTMP is
    // the only Red5 listener that faces the internet.
    next = setProperty(next, "http.host", "127.0.0.1");
    // RTMPT's default 8088 would collide with SRS's loopback HLS port.
    next = setProperty(next, "rtmpt.port", String(RED5_HTTP_PORT + 1));
    return next;
  });

  const hook = red5HookSecret();
  update(RED5_WEB_PROPERTIES, (text) => {
    let next = setProperty(
      text,
      "server.validateCredentialsEndPoint",
      `/api/video/red5-auth?token=${hook}`
    );
    next = setProperty(
      next,
      "server.invalidateCredentialsEndPoint",
      `/api/video/red5-auth/invalidate?token=${hook}`
    );
    next = setProperty(next, "server.host", "127.0.0.1");
    next = setProperty(next, "server.port", String(panelPort()));
    // Red5's own deployment tooling stores this without the `://` suffix
    // (NODE_ROUND_TRIP_AUTH_PROTOCOL=http) and RoundTripAuthValidator appends
    // it when building `<protocol>://<host>:<port><endpoint>`. Writing
    // `http://` here makes that URL `http://://127.0.0.1:...`, so the auth
    // request never reaches this panel's hook.
    next = setProperty(next, "server.protocol", "http");
    return next;
  });

  update(RED5_WEB_XML, (text) => {
    // Ignore Red5's stock commented-out example: only an active bean means the
    // operator already configured authentication.
    const active = text.replace(/<!--[\s\S]*?-->/g, "");
    if (/\bid\s*=\s*["'](?:simpleAuthSecurity|roundTripValidator)["']/.test(active)) {
      return text;
    }
    const snippet = `
    <!-- LetsStreamIt: validate each publish against the panel's current keys. -->
    <bean id="roundTripValidator" class="com.red5pro.server.plugin.simpleauth.datasource.impl.roundtrip.RoundTripAuthValidator" init-method="initialize">
        <property name="adapter" ref="web.handler" />
        <property name="context" ref="web.context" />
        <property name="protocol" value="\${server.protocol}" />
        <property name="host" value="\${server.host}" />
        <property name="port" value="\${server.port}" />
        <property name="validateCredentialsEndPoint" value="\${server.validateCredentialsEndPoint}" />
        <property name="invalidateCredentialsEndPoint" value="\${server.invalidateCredentialsEndPoint}" />
        <property name="clientTokenRequired" value="false" />
    </bean>
    <bean id="simpleAuthSecurity" class="com.red5pro.server.plugin.simpleauth.Configuration">
        <property name="active" value="true" />
        <property name="rtmp" value="true" />
        <property name="rtsp" value="false" />
        <property name="rtc" value="false" />
        <property name="rtmpAllowQueryParamsEnabled" value="true" />
        <property name="allowedRtmpAgents" value="*" />
        <property name="validator" ref="roundTripValidator" />
    </bean>
`;
    const wired = text.replace(/<\/beans>\s*$/, `${snippet}</beans>`);
    if (wired === text) {
      throw new Error(
        `Could not find the closing </beans> in ${RED5_WEB_XML}; Red5 publish authentication was not installed.`
      );
    }
    return wired;
  });

  // The control API is optional: Red5 disables it when security.accessToken is
  // blank. Fill it in when the distribution has the API webapp, so the panel can
  // report live/viewer counts; HLS probing is the fallback when it does not.
  update(RED5_API_PROPERTIES, (text) =>
    setProperty(text, "security.accessToken", red5ApiToken())
  );
  update(RED5_HOSTS_FILE, (text) => {
    // The panel calls the API as 127.0.0.1, so that literal must be allowed even
    // when Red5's stock file already contains `localhost`.
    if (/^\s*(?:127\.0\.0\.1|\*)\s*$/m.test(text)) return text;
    return `${text.replace(/\s*$/, "")}\n127.0.0.1\n`;
  });

  return changed;
}

/**
 * Red5 Free's distribution check. Unlike Red5 Pro it needs no licence and no
 * HLS webapp; it only has to be the official Red5 server tree with its config
 * and the stock `live` application. The panel supplies the HLS half with
 * ffmpeg.
 */
function red5FreeConfigIssue(): string | null {
  if (!fs.existsSync(/* turbopackIgnore: true */ BIN.red5free)) {
    return `Red5 Free is not installed at ${BIN.red5free}. Install the open-source Red5 Server release at ${RED5_FREE_HOME} (or set RED5_FREE_HOME / RED5_FREE_BIN), or run install.sh.`;
  }
  try {
    fs.accessSync(BIN.red5free, fs.constants.X_OK);
  } catch {
    return `${BIN.red5free} is not executable. Run chmod +x on Red5 Free's red5.sh.`;
  }
  for (const [file, what] of [
    [RED5_FREE_CONF_FILE, "conf/red5.properties"],
    [RED5_FREE_LIVE_DIR, "webapps/live"],
  ] as const) {
    if (!fs.existsSync(/* turbopackIgnore: true */ file)) {
      return `Red5 Free is missing ${what} under ${RED5_FREE_HOME}. Install the official Red5 Server distribution, not only its launcher.`;
    }
  }
  return null;
}

/**
 * Point Red5 Free at its own RTMP port and keep its HTTP listener loopback-only.
 * Its HLS is produced by the panel's ffmpeg bridge, not by Red5 itself.
 */
function configureRed5Free(): boolean {
  const issue = red5FreeConfigIssue();
  if (issue) throw new Error(issue);
  let changed = false;
  try {
    const before = fs.readFileSync(RED5_FREE_CONF_FILE, "utf8");
    let next = setProperty(before, "rtmp.port", String(RED5_FREE_RTMP_PORT));
    // OBS publishes from another machine, so RTMP must not inherit a loopback
    // host from a stock or previously edited properties file.
    next = setProperty(next, "rtmp.host", "0.0.0.0");
    next = setProperty(next, "http.port", String(RED5_FREE_HTTP_PORT));
    next = setProperty(next, "http.host", "127.0.0.1");
    // RTMPT is not used; keep its stock port out of the panel's loopback range.
    next = setProperty(next, "rtmpt.port", String(RED5_FREE_HTTP_PORT + 1));
    changed = writeIfChanged(RED5_FREE_CONF_FILE, next);
  } catch (err) {
    throw new Error(`Could not update ${RED5_FREE_CONF_FILE}: ${(err as Error).message}`);
  }
  return changed;
}

// ---------------------------------------------------------------------------
// Config generation
// ---------------------------------------------------------------------------

/**
 * Build mediamtx.yml for every MediaMTX video station.
 *
 * A station's stream key is its MediaMTX path, and publish rights are granted
 * only on paths that exactly match a current station key (regex-anchored).
 * Anonymous clients keep read/playback on every path, so viewers need no
 * credentials while nobody can hijack a broadcast without a valid key.
 */
async function buildMediaMtxConfig(): Promise<string> {
  const rows = await db()
    .select({ id: stations.id, name: stations.name, streamKey: stations.streamKey })
    .from(stations)
    .where(and(eq(stations.kind, "video"), eq(stations.engine, "mediamtx")));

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
    "# WebRTC and MoQ would each need their own public ports and key material;",
    "# SRT does not — it is one UDP listener on this same ingest, and its",
    "# retransmission keeps a DJ's picture alive on a lossy uplink.",
    "webrtc: false",
    "moq: false",
    "srt: true",
    `srtAddress: :${SRT_PORT}`,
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

/**
 * SRS's config is deliberately independent of the station list: SRS writes HLS
 * for whatever app/stream is published, and its on_publish hook asks the panel
 * whether that stream key is current. So adding or deleting a station needs no
 * SRS rewrite or restart.
 */
function buildSrsConfig(): string {
  fs.mkdirSync(path.join(SRS_HLS_DIR, "live"), { recursive: true });
  const secret = srsHookSecret();
  return [
    "# LetsStreamIt live-video ingest — generated by the panel. Do not edit by hand.",
    `listen ${SRS_RTMP_PORT};`,
    `pid ${path.join(INGRESS_DIR, "srs.pid")};`,
    "max_connections 1000;",
    "daemon off;",
    "srs_log_tank console;",
    "srs_log_level info;",
    "",
    "# Loopback only: the panel polls the API and proxies HLS.",
    "http_api {",
    "    enabled on;",
    `    listen 127.0.0.1:${SRS_API_PORT};`,
    "}",
    "http_server {",
    "    enabled on;",
    `    listen 127.0.0.1:${SRS_HLS_PORT};`,
    `    dir ${SRS_HLS_DIR};`,
    "}",
    "",
    "vhost __defaultVhost__ {",
    "    http_hooks {",
    "        enabled on;",
    `        on_publish http://127.0.0.1:${panelPort()}/api/video/srs-auth?token=${secret};`,
    "    }",
        "    hls {",
        "        enabled on;",
        `        hls_path ${SRS_HLS_DIR};`,
        "        hls_fragment 1;",
        "        hls_window 6;",
        // hls_ctx wraps the media playlist in a session-tagged master and
        // counts each HLS session as a client, which is where SRS gets a
        // viewer count for browser playback (verified with 6.0.195).",
        "        hls_ctx on;",
    "        hls_m3u8_file [app]/[stream].m3u8;",
    "        hls_ts_file [app]/[stream]-[seq].ts;",
    "    }",
    "}",
    "",
  ].join("\n");
}

/**
 * The account nginx runs its workers as.
 *
 * The panel's ingest config used to name `user root;` whenever the panel itself
 * ran as root, because the HLS and temp trees belong to whoever started the
 * panel and a distro default like `www-data` cannot write them. That bought
 * write access by running every worker — and so the RTMP module's parsing of
 * whatever an encoder sends — with full privileges. Instead the trees are
 * handed to the worker account and nginx drops privileges as it normally does.
 *
 * The account is nginx's own build-time `--user=` when it names one, then the
 * distro conventions, and `nobody` as the last resort every Unix has. An
 * account only counts when /etc/passwd really has it, because naming a missing
 * user makes nginx refuse to start.
 */
const NGINX_WORKER_FALLBACKS = ["www-data", "nginx", "nobody"];

/** The passwd entry for an account, or null when this host has no such user. */
function accountEntry(name: string): { uid: number; gid: number } | null {
  try {
    const line = fs
      .readFileSync("/etc/passwd", "utf8")
      .split("\n")
      .find((row) => row.startsWith(`${name}:`));
    if (!line) return null;
    const [, , uid, gid] = line.split(":");
    const entry = { uid: Number(uid), gid: Number(gid) };
    return Number.isFinite(entry.uid) && Number.isFinite(entry.gid) ? entry : null;
  } catch {
    return null;
  }
}

function nginxBuildUser(): string | undefined {
  try {
    // `nginx -V` writes its configure arguments to stderr.
    const probe = spawnSync(/* turbopackIgnore: true */ BIN.nginx, ["-V"], {
      encoding: "utf8",
      timeout: 2500,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const text = `${probe.stdout ?? ""}\n${probe.stderr ?? ""}`;
    return text.match(/--user=([A-Za-z0-9_.-]+)/)?.[1];
  } catch {
    return undefined;
  }
}

function nginxWorkerAccount(): { name: string; uid: number; gid: number } | undefined {
  for (const candidate of [nginxBuildUser(), ...NGINX_WORKER_FALLBACKS]) {
    if (!candidate) continue;
    const entry = accountEntry(candidate);
    if (entry) return { name: candidate, ...entry };
  }
  return undefined;
}

/**
 * Hand the HLS and temp trees to the nginx worker, once.
 *
 * A recursive chown runs only while the top directory still belongs to someone
 * else, so this is a one-time migration on an existing host and never a walk of
 * a live segment directory on every status poll. If the chown does not take
 * effect the engine is reported broken here, where the operator can read why,
 * rather than on air with a worker that cannot write a segment.
 */
function ownNginxDirsFor(worker: { name: string; uid: number; gid: number }): void {
  for (const dir of [NGINX_HLS_DIR, NGINX_TMP_DIR]) {
    let current: fs.Stats;
    try {
      current = fs.statSync(/* turbopackIgnore: true */ dir);
    } catch {
      continue;
    }
    if (current.uid === worker.uid && current.gid === worker.gid) continue;
    spawnSync("chown", ["-R", `${worker.uid}:${worker.gid}`, dir], {
      timeout: 5000,
      stdio: "ignore",
    });
    let after: fs.Stats | null = null;
    try {
      after = fs.statSync(/* turbopackIgnore: true */ dir);
    } catch {
      after = null;
    }
    if (!after || after.uid !== worker.uid) {
      throw new Error(
        `Could not hand ${dir} to the nginx worker account ${worker.name} (uid ${worker.uid}), ` +
          `so nginx would not be able to write HLS. Run chown -R ${worker.name} ${dir} as root, ` +
          `or start the panel with the account that owns it.`
      );
    }
  }
}

/**
 * nginx-rtmp's config is static for the same reason SRS's is: the on_publish
 * hook asks the panel whether a stream name is current, and nginx's HLS module
 * writes whatever is published. A separate nginx instance (dedicated config and
 * prefix) keeps the RTMP listener away from the host's port-80 web server.
 */
function buildNginxConfig(): string {
  fs.mkdirSync(NGINX_HLS_DIR, { recursive: true });
  for (const dir of ["client_body", "proxy", "fastcgi", "uwsgi", "scgi"]) {
    fs.mkdirSync(path.join(NGINX_TMP_DIR, dir), { recursive: true });
  }
  const rtmpModule = nginxModulePath();
  const secret = nginxHookSecret();
  // Only a root master may name a `user`; a non-root master must omit the
  // directive, and its own account already owns these directories.
  const worker = process.getuid?.() === 0 ? nginxWorkerAccount() : undefined;
  if (worker) ownNginxDirsFor(worker);
  const lines = [
    "# LetsStreamIt live-video ingest — generated by the panel. Do not edit by hand.",
    ...(rtmpModule ? [`load_module ${rtmpModule};`] : ["# RTMP support is compiled into this nginx."]),
    // Workers write the HLS segments into the tree handed to them above; they
    // never run as root, because this server parses whatever an encoder sends.
    ...(worker ? [`user ${worker.name};`] : []),
    "worker_processes 1;",
    "daemon off;",
    `pid ${NGINX_MASTER_PID_FILE};`,
    // Keep nginx's own diagnostics in the same file the panel exposes as the
    // ingest log; a config or module failure is then readable on the station
    // page instead of only in a distro log the panel does not know about.
    `error_log ${path.join(INGRESS_DIR, "nginx.log")} info;`,
    "events {",
    "    worker_connections 1024;",
    "}",
    "rtmp {",
    "    server {",
    `        listen ${NGINX_RTMP_PORT};`,
    "        chunk_size 4096;",
    "        application live {",
    "            live on;",
    "            record off;",
    "            hls on;",
    `            hls_path ${NGINX_HLS_DIR};`,
    "            hls_fragment 1s;",
    "            hls_playlist_length 6s;",
    "            hls_cleanup on;",
    "            hls_nested off;",
    // The lower-third overlay bridge reads this station's stream back from
    // loopback RTMP; nginx-rtmp refuses reads unless play is allowed.
    "            allow play all;",
    `            on_publish http://127.0.0.1:${panelPort()}/api/video/nginx-auth?token=${secret};`,
    "        }",
    "    }",
    "}",
    "http {",
    "    access_log off;",
    `    client_body_temp_path ${path.join(NGINX_TMP_DIR, "client_body")};`,
    `    proxy_temp_path ${path.join(NGINX_TMP_DIR, "proxy")};`,
    `    fastcgi_temp_path ${path.join(NGINX_TMP_DIR, "fastcgi")};`,
    `    uwsgi_temp_path ${path.join(NGINX_TMP_DIR, "uwsgi")};`,
    `    scgi_temp_path ${path.join(NGINX_TMP_DIR, "scgi")};`,
    "    server {",
    `        listen 127.0.0.1:${NGINX_HLS_PORT};`,
    "        location /hls/ {",
    `            alias ${NGINX_HLS_DIR}/;`,
    "            add_header Cache-Control no-cache;",
    "            types {",
    "                application/vnd.apple.mpegurl m3u8;",
    "                video/mp2t ts;",
    "            }",
    "        }",
    "    }",
    "}",
    "",
  ];
  return lines.join("\n");
}

async function buildGeneratedConfig(engine: VideoEngine): Promise<string> {
  if (engine === "srs") return buildSrsConfig();
  if (engine === "nginx") return buildNginxConfig();
  return buildMediaMtxConfig();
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

function readPid(engine: VideoEngine): number | undefined {
  try {
    const pid = Number(fs.readFileSync(enginePaths(engine).pidFile, "utf8").trim());
    return Number.isFinite(pid) && pid > 0 ? pid : undefined;
  } catch {
    return undefined;
  }
}

export function ingestRunning(engineInput: VideoEngine | string = VIDEO_ENGINE.id): boolean {
  const engine = normalizeVideoEngine(engineInput);
  const child = globalVt.__lsiIngest?.[engine];
  if (child && child.pid && alive(child.pid)) return true;
  return alive(readPid(engine));
}

/**
 * Write the generated config, but only when it actually changed.
 *
 * The write is atomic (temp file + rename). MediaMTX watches this file and
 * reloads it; SRS does not watch, so `ensureIngest` restarts SRS only when its
 * (nearly static) config really changed.
 */
function writeConfigIfChanged(engine: VideoEngine, text: string): boolean {
  const { confFile } = enginePaths(engine);
  if (!confFile) throw new Error(`${info(engine).label} has no panel-generated config`);
  let current = "";
  try {
    current = fs.readFileSync(confFile, "utf8");
  } catch {
    /* first run */
  }
  if (current === text) {
    try {
      fs.chmodSync(confFile, 0o600);
    } catch {
      /* best effort */
    }
    return false;
  }
  fs.mkdirSync(INGRESS_DIR, { recursive: true });
  const tmp = `${confFile}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  try {
    fs.chmodSync(tmp, 0o600);
  } catch {
    /* best effort */
  }
  fs.renameSync(tmp, confFile);
  return true;
}

/**
 * Where the installer's `ensure_java_21` puts the JRE. Red5 2.0.53 is built for
 * Java 21, so only a 21+ tree is usable even when an older Java is installed
 * beside it as the host default.
 */
const JAVA_21_ROOTS = ["/usr/lib/jvm", "/usr/lib64/jvm", "/usr/java"];

/** Ask a java binary for its own home directory and specification version. */
function probeJava(binary: string): { home: string; major: number } | undefined {
  try {
    const probe = spawnSync(binary, ["-XshowSettings:properties", "-version"], {
      encoding: "utf8",
      timeout: 2500,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const text = `${probe.stdout ?? ""}\n${probe.stderr ?? ""}`;
    const home = text.match(/^\s*java\.home\s*=\s*(.+)$/m)?.[1]?.trim();
    const major = text.match(/^\s*java\.specification\.version\s*=\s*(\d+)/m)?.[1];
    return home && major ? { home, major: Number(major) } : undefined;
  } catch {
    return undefined;
  }
}

/** `21` for `/usr/lib/jvm/java-21-openjdk-amd64`, from the tree or its binary. */
function javaMajor(home: string): number | undefined {
  try {
    const release = fs.readFileSync(path.join(home, "release"), "utf8");
    const declared = release.match(/^JAVA_VERSION="?(\d+)/m);
    if (declared) return Number(declared[1]);
  } catch {
    // A JRE may have no release file; its own binary is asked below.
  }
  const binary = path.join(home, "bin", "java");
  if (!fs.existsSync(binary)) return undefined;
  return probeJava(binary)?.major;
}

/** A Java 21+ tree from the distro JVM directories, when one is installed. */
export function installedJava21Home(roots: string[] = JAVA_21_ROOTS): string | undefined {
  for (const root of roots) {
    let names: string[] = [];
    try {
      names = fs.readdirSync(root);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!/^(?:java|jdk|jre)-21(?:[.-]|$)|^java-1\.21/.test(name)) continue;
      const home = path.join(root, name);
      if (!fs.existsSync(path.join(home, "bin", "java"))) continue;
      const major = javaMajor(home);
      // The directory name already says 21; trust it when it cannot be read.
      if (major === undefined || major >= 21) return home;
    }
  }
  return undefined;
}

/** The first executable `java` on `env`'s PATH, if any. */
function javaOnPath(env: Record<string, string | undefined>): string | undefined {
  for (const dir of (env.PATH ?? process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const binary = path.join(dir, "java");
    try {
      fs.accessSync(binary, fs.constants.X_OK);
      return binary;
    } catch {
      // Most PATH entries have no java; keep looking for one that does.
    }
  }
  return undefined;
}

/**
 * The Java home Red5 must launch with.
 *
 * Red5's launch scripts use `${JAVA_HOME}/bin/java`, so Red5 needs a JAVA_HOME
 * rather than merely a `java` on PATH. It also needs Java 21: 2.0.53 is compiled
 * for class-file version 65, and a host that still exports the Ubuntu 22.04
 * default `JAVA_HOME=…/java-17-openjdk-amd64` makes Red5 die with
 * UnsupportedClassVersionError even though install.sh added Java 21 beside it.
 * A 21+ JRE therefore wins over the inherited value: `RED5_JAVA_HOME` when the
 * operator set one, then an installed 21 tree, then a 21+ JAVA_HOME or `java` on
 * PATH. Only when no 21 exists is the old value passed through, which leaves
 * Red5's real version error in its log instead of launching `/bin/java`.
 */
export function resolveRed5JavaHome(
  env: Record<string, string | undefined> = process.env,
  roots: string[] = JAVA_21_ROOTS
): string | undefined {
  const explicit = env.RED5_JAVA_HOME?.trim();
  if (explicit && fs.existsSync(path.join(explicit, "bin", "java"))) return explicit;
  const installed = installedJava21Home(roots);
  if (installed) return installed;
  const inherited = env.JAVA_HOME?.trim();
  if (inherited && (javaMajor(inherited) ?? 0) >= 21) return inherited;
  const onPath = javaOnPath(env);
  const probed = onPath ? probeJava(onPath) : undefined;
  if (probed && probed.major >= 21) return probed.home;
  return inherited || probed?.home || undefined;
}

/**
 * Leave a readable reason in the ingest log when Red5's JRE cannot run it.
 * Red5's own launcher then fails with the real error, but says nothing about
 * the Java version if an old JAVA_HOME was the cause.
 */
function noteRed5Java(engine: VideoEngine, home: string | undefined): void {
  const major = home === undefined ? undefined : javaMajor(home);
  let note: string | undefined;
  if (!home) {
    note =
      `[panel] no Java runtime was found for ${info(engine).label}. ` +
      "Install Java 21 (openjdk-21-jre-headless) or set RED5_JAVA_HOME.\n";
  } else if (major !== undefined && major < 21) {
    note =
      `[panel] ${info(engine).label} needs Java 21, but JAVA_HOME=${home} is Java ${major}. ` +
      "Install Java 21 (openjdk-21-jre-headless) or set RED5_JAVA_HOME.\n";
  }
  if (!note) return;
  try {
    fs.appendFileSync(enginePaths(engine).logFile, note);
  } catch {
    /* the log is best-effort */
  }
}

function engineArgs(engine: VideoEngine, paths: EnginePaths): string[] {
  if (engine === "red5" || engine === "red5free") return [];
  if (!paths.confFile) throw new Error(`${info(engine).label} has no panel-generated config`);
  if (engine === "nginx") return ["-c", paths.confFile, "-p", INGRESS_DIR];
  if (engine === "srs") return ["-c", paths.confFile];
  return [paths.confFile];
}

function spawnIngest(engine: VideoEngine): void {
  const paths = enginePaths(engine);
  fs.mkdirSync(path.join(INGRESS_DIR, "logs"), { recursive: true });
  const fd = fs.openSync(paths.logFile, "a");
  let child: ChildProcess;
  try {
    // MediaMTX takes its YAML path; SRS and nginx take `-c`; Red5's red5.sh
    // must run from the distribution root and finds conf/ relative to RED5_HOME.
    // nginx also gets a private prefix so its temp files stay in the panel's
    // runtime tree rather than the distro's /var/lib/nginx.
    const env = { ...process.env };
    if (engine === "red5" || engine === "red5free") {
      env.RED5_HOME = engine === "red5" ? RED5_HOME : RED5_FREE_HOME;
      const home = resolveRed5JavaHome();
      if (home) env.JAVA_HOME = home;
      noteRed5Java(engine, home);
    }
    child = spawn(paths.binary, engineArgs(engine, paths), {
      cwd: engine === "red5" ? RED5_HOME : engine === "red5free" ? RED5_FREE_HOME : INGRESS_DIR,
      detached: true,
      stdio: ["ignore", fd, fd],
      env,
    });
  } finally {
    // The child owns its duplicate of the descriptor; the parent's copy is not
    // needed and would leak once per spawn.
    fs.closeSync(fd);
  }
  // `spawn` reports a missing loader or a vanished binary asynchronously. An
  // unhandled 'error' event would take the whole panel down from inside a
  // request, so it is written to the ingest log and nothing escapes — the same
  // guard the audio engines' spawnDetached has.
  child.once("error", (err) => {
    try {
      fs.appendFileSync(paths.logFile, `[panel] failed to start ${paths.binary}: ${err.message}\n`);
    } catch {
      /* the log is best-effort; this handler must never throw */
    }
  });
  child.unref();
  globalVt.__lsiIngest = { ...(globalVt.__lsiIngest ?? {}), [engine]: child };
  if (child.pid) {
    try {
      fs.writeFileSync(paths.pidFile, String(child.pid));
    } catch {
      /* ignore */
    }
  }
}

/**
 * Make sure the ingest server is running with an up-to-date config.
 *
 * A status poll from the UI is a no-op. When the config does change (a video
 * station created, deleted or its key rotated) MediaMTX rewrites it and picks it
 * up with its own file watcher — deliberately no restart, because restarting
 * would cut off whatever is on air. SRS's config is static, but if it does
 * change (the panel port or hook secret moved), SRS is restarted so the hook is
 * never left stale.
 */
export async function ensureIngest(
  engineInput: VideoEngine | string = VIDEO_ENGINE.id
): Promise<{ ok: true } | { ok: false; error: string }> {
  const engine = normalizeVideoEngine(engineInput);
  const paths = enginePaths(engine);
  if (engine === "red5" || engine === "red5free" || engine === "nginx") {
    // These have their own validation: Red5 Pro needs a licensed tree, Red5
    // Free needs its open-source distribution, and nginx needs its RTMP module
    // — not merely an executable file.
    const issue =
      engine === "red5"
        ? red5ConfigIssue()
        : engine === "red5free"
          ? red5FreeConfigIssue()
          : nginxConfigIssue();
    if (issue) return { ok: false, error: issue };
  } else if (!videoAvailable(engine)) {
    const hint = engine === "srs" ? "SRS_BIN" : "MEDIAMTX_BIN";
    return {
      ok: false,
      error:
        `${info(engine).label} is not installed on this server. Run the installer or place the ` +
        `${engine === "srs" ? "srs" : "mediamtx"} binary at ${paths.binary} (${hint} overrides the path).`,
    };
  }
  let changed: boolean;
  try {
    changed =
      engine === "red5"
        ? configureRed5()
        : engine === "red5free"
          ? configureRed5Free()
          : writeConfigIfChanged(engine, await buildGeneratedConfig(engine));
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
  if (!ingestRunning(engine)) {
    spawnIngest(engine);
  } else if (
    changed &&
    (engine === "srs" || engine === "red5" || engine === "red5free" || engine === "nginx")
  ) {
    // SRS, Red5, and nginx do not watch their config. Their HLS/hook settings
    // are static and only change when the panel port or hook secret moved, so
    // this restart only happens on a real change.
    await restartIngest(engine);
  }
  return { ok: true };
}

function killIngest(engine: VideoEngine): void {
  // The Red5 Free HLS bridge is a separate process tree per station. Stopping
  // or restarting its ingest would otherwise leave ffmpeg pulling a dead RTMP
  // path, so stop the bridges with it. They are recreated on the next status
  // poll after the ingest comes back.
  if (engine === "red5free") stopRed5FreePackagers();
  const pid = globalVt.__lsiIngest?.[engine]?.pid ?? readPid(engine);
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
    fs.rmSync(enginePaths(engine).pidFile, { force: true });
  } catch {
    /* ignore */
  }
}

export async function restartIngest(engineInput: VideoEngine | string = VIDEO_ENGINE.id): Promise<void> {
  const engine = normalizeVideoEngine(engineInput);
  killIngest(engine);
  await new Promise((r) => setTimeout(r, 400));
  spawnIngest(engine);
}

export function stopIngest(engineInput: VideoEngine | string = VIDEO_ENGINE.id): void {
  const engine = normalizeVideoEngine(engineInput);
  killIngest(engine);
  if (globalVt.__lsiIngest) delete globalVt.__lsiIngest[engine];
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

type MediaMtxPath = {
  ready?: boolean;
  source?: { id?: string; type?: string } | null;
  readers?: unknown[];
  tracks2?: { codec?: string; codecProps?: Record<string, unknown> | null }[];
};

type SrsStream = {
  name?: string;
  clients?: number;
  publish?: { active?: boolean; cid?: string | number | null } | null;
  video?: { width?: number; height?: number } | null;
};

async function mediaMtxStatus(name: string): Promise<VideoStatus> {
  try {
    const res = await fetch(`${apiBaseUrl("mediamtx")}/v3/paths/get/${encodeURIComponent(name)}`, {
      signal: AbortSignal.timeout(2500),
      cache: "no-store",
    });
    if (!res.ok) return { ...OFFLINE, ingestUp: res.status !== 400 };
    const data = (await res.json()) as MediaMtxPath;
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

type Red5StreamStats = {
  active_subscribers?: number | string;
  publish_name?: string;
};

async function red5Status(name: string): Promise<VideoStatus> {
  let ingestUp = false;
  try {
    // A successful single-stream call proves the control API and gives the
    // subscriber count. When the API webapp is absent or the token is rejected,
    // the HLS probe below still tells us whether the station is live.
    const token = red5ApiToken();
    const res = await fetch(
      `${apiBaseUrl("red5")}/api/v1/applications/live/streams/${encodeURIComponent(name)}?accessToken=${encodeURIComponent(token)}`,
      { signal: AbortSignal.timeout(2500), cache: "no-store" }
    );
    ingestUp = true;
    if (res.ok) {
      const payload = (await res.json()) as { data?: Red5StreamStats };
      const stat = payload.data ?? {};
      const viewers = Number(stat.active_subscribers);
      return {
        live: true,
        viewers: Number.isFinite(viewers) ? Math.max(0, viewers) : 0,
        width: null,
        height: null,
        publisher: typeof stat.publish_name === "string" ? stat.publish_name : null,
        ingestUp: true,
      };
    }
  } catch {
    /* Red5 is down or the API is unavailable; try the HLS endpoint. */
  }

  const hls = await hlsStatus("red5", `/live/${encodeURIComponent(name)}.m3u8`);
  return { ...hls, ingestUp: ingestUp || hls.ingestUp };
}

/** A manifest fetch is the only liveness signal nginx-rtmp offers. */
async function nginxStatus(name: string): Promise<VideoStatus> {
  return hlsStatus("nginx", `/hls/${encodeURIComponent(name)}.m3u8`);
}

async function hlsStatus(engine: VideoEngine, path: string): Promise<VideoStatus> {
  try {
    const res = await fetch(`${hlsBaseUrl(engine)}${path}`, {
      signal: AbortSignal.timeout(2500),
      cache: "no-store",
    });
    return { ...OFFLINE, live: res.ok, ingestUp: true };
  } catch {
    return OFFLINE;
  }
}

async function srsStatus(name: string): Promise<VideoStatus> {
  try {
    const res = await fetch(`${apiBaseUrl("srs")}/api/v1/streams/?count=1000`, {
      signal: AbortSignal.timeout(2500),
      cache: "no-store",
    });
    if (!res.ok) return OFFLINE;
    const data = (await res.json()) as { streams?: SrsStream[] };
    const stream = (data.streams ?? []).find((one) => one.name === name);
    if (!stream) return { ...OFFLINE, ingestUp: true };
    const live = stream.publish?.active === true;
    const clients = typeof stream.clients === "number" ? stream.clients : 0;
    // SRS counts the publisher in `clients` (verified against 6.0.195). With
    // hls_ctx on, each browser HLS session also has a fake client, so the
    // remainder is the station's viewers rather than only RTMP readers.
    return {
      live,
      viewers: Math.max(0, clients - (live ? 1 : 0)),
      width: typeof stream.video?.width === "number" ? stream.video.width : null,
      height: typeof stream.video?.height === "number" ? stream.video.height : null,
      publisher: stream.publish?.cid != null ? String(stream.publish.cid) : null,
      ingestUp: true,
    };
  } catch {
    return OFFLINE;
  }
}

/** Ask the engine about one station's path. */
export async function videoStatus(
  streamKey: string | null,
  engineInput: VideoEngine | string = VIDEO_ENGINE.id
): Promise<VideoStatus> {
  if (!streamKey) return OFFLINE;
  const engine = normalizeVideoEngine(engineInput);
  if (!videoAvailable(engine)) return OFFLINE;
  if (engine === "srs") return srsStatus(videoPathFor(streamKey));
  if (engine === "red5") return red5Status(videoPathFor(streamKey));
  if (engine === "red5free") {
    // With a lower third on, the picture viewers get comes from the overlay
    // bridge, not the plain copy bridge. Start it here (as the plain bridge
    // starts from this same poll) and judge liveness by its manifest, so the
    // video tab and the public page report what viewers actually see.
    const overlay = await overlayStationForStreamKey(streamKey);
    if (overlay) {
      const start = await ensureOverlayHls(overlay.stationId, streamKey, engine);
      const live = start.ok && overlayManifestFresh(streamKey);
      return {
        ...OFFLINE,
        live,
        publisher: live ? videoPathFor(streamKey) : null,
        ingestUp: ingestRunning("red5free"),
      };
    }
    return red5FreeStatus(streamKey);
  }
  if (engine === "nginx") return nginxStatus(videoPathFor(streamKey));
  return mediaMtxStatus(videoPathFor(streamKey));
}

// ---------------------------------------------------------------------------
// HLS proxying helpers
// ---------------------------------------------------------------------------

/**
 * The manifest file name the panel asks its own proxy for. SRS, Red5 and nginx
 * put the manifest beside their segments (`<stream>.m3u8`), while MediaMTX uses
 * a per-path directory; `index.m3u8` stays the player-facing name, and the
 * proxy maps it to the engine's real manifest.
 */
export function hlsEntryFile(engine: VideoEngine, streamKey: string): string {
  return engine === "srs" || engine === "red5" || engine === "nginx"
    ? `${videoPathFor(streamKey)}.m3u8`
    : "index.m3u8";
}

/**
 * Resolve a player's `?file=` path for one engine.
 *
 * SRS, Red5 and nginx write every station's manifest and segments into one app
 * folder. `index.m3u8` is the name players ask for, so it is aliased to
 * `<stream>.m3u8`; all other names must be this station's own manifest or
 * numbered segment, because the folder itself does not isolate stations.
 * MediaMTX has a per-path directory, so its files need no filtering here.
 * Returns null when the file belongs to another station or another shape.
 */
export function resolveHlsFile(
  engine: VideoEngine,
  streamKey: string,
  file: string
): string | null {
  if (engine === "red5free") {
    // The ffmpeg bridge writes one flat playlist per stream key. Only its own
    // manifest and numbered segments are served; the directory itself isolates
    // stations, so there is no shared app folder to filter against.
    return file === "index.m3u8" || /^segment-\d+\.ts$/.test(file) ? file : null;
  }
  const besideApp = engine === "srs" || engine === "red5" || engine === "nginx";
  const resolved = besideApp && file === "index.m3u8" ? hlsEntryFile(engine, streamKey) : file;
  if (!besideApp) return resolved;
  const base = videoPathFor(streamKey);
  const ownFile =
    resolved === `${base}.m3u8` ||
    new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[_-]\\d+\\.ts$`).test(resolved);
  return ownFile ? resolved : null;
}

/**
 * Red5 Free is RTMP-only. This bridge copies one station's RTMP stream into
 * HLS segments beside a local manifest; the video route serves those files
 * directly. It is started lazily by the status poll, because a viewer only
 * requests HLS after the station reports live — without this the player would
 * wait forever for a manifest that no process is writing.
 */
const RED5_FREE_HLS_RETRY_MS = 10_000;
const RED5_FREE_HLS_PID = "packager.pid";

function red5FreeHlsDir(streamKey: string): string {
  return path.join(RED5_FREE_HLS_DIR, streamKey);
}

/** The only files the Red5 Free proxy serves for a station. */
export function red5FreeHlsFile(streamKey: string, file: string): string | null {
  if (!/^[A-Za-z0-9_-]+$/.test(streamKey)) return null;
  if (file !== "index.m3u8" && !/^segment-\d+\.ts$/.test(file)) return null;
  return path.join(red5FreeHlsDir(streamKey), file);
}

/** Read one HLS file from the Red5 Free bridge; null when it is not ready. */
export function readRed5FreeHlsFile(streamKey: string, file: string): Buffer | null {
  const target = red5FreeHlsFile(streamKey, file);
  if (!target) return null;
  try {
    return fs.readFileSync(target);
  } catch {
    return null;
  }
}

/** Whether the bridge has written a manifest recently enough to be live. */
export function red5FreeManifestFresh(streamKey: string, maxAgeMs = 8_000): boolean {
  try {
    return Date.now() - fs.statSync(path.join(red5FreeHlsDir(streamKey), "index.m3u8")).mtimeMs < maxAgeMs;
  } catch {
    return false;
  }
}

export function ensureRed5FreeHls(
  streamKey: string
): { ok: true } | { ok: false; error: string } {
  if (!/^[A-Za-z0-9_-]+$/.test(streamKey)) {
    return { ok: false, error: "Invalid Red5 Free stream key." };
  }
  if (!videoAvailable("red5free")) {
    return { ok: false, error: red5FreeConfigIssue() ?? "Red5 Free is unavailable." };
  }
  if (!fs.existsSync(/* turbopackIgnore: true */ BIN.ffmpeg)) {
    return {
      ok: false,
      error: `ffmpeg is required to turn Red5 Free's RTMP into HLS (expected at ${BIN.ffmpeg}).`,
    };
  }
  if (!ingestRunning("red5free")) {
    return { ok: false, error: "The Red5 Free ingest server is not running." };
  }

  const dir = red5FreeHlsDir(streamKey);
  const pidFile = path.join(dir, RED5_FREE_HLS_PID);
  const running = readPidAt(pidFile);
  if (running && alive(running)) return { ok: true };

  const now = Date.now();
  const attempts = (globalVt.__lsiRed5FreeHlsAt ??= {});
  if (attempts[streamKey] && now - attempts[streamKey] < RED5_FREE_HLS_RETRY_MS) {
    // Do not turn a five-second status poll into a spawn loop while OBS is
    // still connecting. The next poll after the cooldown tries again.
    return { ok: true };
  }
  attempts[streamKey] = now;

  try {
    // A new publish should not replay the previous session's segments.
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const log = path.join(dir, "ffmpeg.log");
    const fd = fs.openSync(log, "a");
    let child: ChildProcess;
    try {
      child = spawnCapped(
        BIN.ffmpeg,
        [
          "-hide_banner",
          "-loglevel", "warning",
          "-nostdin",
          "-fflags", "+genpts",
          "-i", `rtmp://127.0.0.1:${RED5_FREE_RTMP_PORT}/live/${videoPathFor(streamKey)}`,
          "-map", "0:v:0?",
          "-map", "0:a:0?",
          "-c", "copy",
          "-max_muxing_queue_size", "1024",
          "-f", "hls",
          "-hls_time", "2",
          "-hls_list_size", "6",
          "-hls_flags", "delete_segments+omit_endlist+independent_segments",
          "-hls_segment_filename", path.join(dir, "segment-%05d.ts"),
          "-y",
          path.join(dir, "index.m3u8"),
        ],
        { cwd: dir, detached: true, stdio: ["ignore", fd, fd], env: process.env },
        // One bridge per stream key, so the cap is keyed by the key: it follows
        // the station through a key rotation without needing the station row.
        {
          key: streamKey,
          kind: "video",
          onNote: (note) => {
            try {
              fs.appendFileSync(log, `${note}\n`);
            } catch {
              /* best effort */
            }
          },
        }
      );
    } finally {
      fs.closeSync(fd);
    }
    child.once("error", (err) => {
      try {
        fs.appendFileSync(log, `[panel] failed to start ffmpeg: ${err.message}\n`);
      } catch {
        /* best-effort log */
      }
    });
    child.once("exit", () => {
      try {
        if (readPidAt(pidFile) === child.pid) fs.rmSync(pidFile, { force: true });
      } catch {
        /* ignore */
      }
    });
    child.unref();
    if (child.pid) fs.writeFileSync(pidFile, String(child.pid));
    return { ok: true };
  } catch (err) {
    return { ok: false, error: `Could not start Red5 Free's HLS bridge: ${(err as Error).message}` };
  }
}

/** Stop one station's Red5 Free HLS bridge — used when its stream key rotates. */
export function stopRed5FreeHls(streamKey: string): void {
  if (!/^[A-Za-z0-9_-]+$/.test(streamKey)) return;
  const pidFile = path.join(red5FreeHlsDir(streamKey), RED5_FREE_HLS_PID);
  const pid = readPidAt(pidFile);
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
    fs.rmSync(pidFile, { force: true });
  } catch {
    /* ignore */
  }
}

/** Stop every Red5 Free HLS bridge; used when its ingest is stopped/restarted. */
function stopRed5FreePackagers(): void {
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(RED5_FREE_HLS_DIR, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) stopRed5FreeHls(entry.name);
  }
}

// ---------------------------------------------------------------------------
// Lower-third overlay bridge
//
// Every video ingest publishes RTMP on loopback (the panel already sends its
// test signal that way). With a lower third switched on, the panel reads that
// same stream back with ffmpeg, burns the now-playing text into the picture
// and writes its own HLS directory; the video route serves those files instead
// of the engine's. Drawing on a picture needs a re-encode, so this bridge is
// the one place in the video path where the panel spends video CPU.
// ---------------------------------------------------------------------------

const OVERLAY_HLS_DIR = path.join(INGRESS_DIR, "overlay-hls");
const OVERLAY_HLS_PID = "overlay.pid";
const OVERLAY_HLS_RETRY_MS = 10_000;

function overlayHlsDir(streamKey: string): string {
  return path.join(OVERLAY_HLS_DIR, streamKey);
}

/** The loopback RTMP address one engine serves a station's stream on. */
export function rtmpLoopbackUrl(engine: VideoEngine, streamKey: string): string {
  const name = videoPathFor(streamKey);
  // Red5 Pro wants its simple-auth pair on the app URL, in the same shape the
  // panel's test signal publishes with (startTestSignal).
  if (engine === "red5") {
    return `rtmp://127.0.0.1:${rtmpPortFor("red5")}/live?${rtmpQueryFor("red5")}/${name}`;
  }
  if (engine === "mediamtx") return `rtmp://127.0.0.1:${rtmpPortFor("mediamtx")}/${name}`;
  return `rtmp://127.0.0.1:${rtmpPortFor(engine)}/live/${name}`;
}

/** The only files the overlay proxy serves: the bridge's own flat output. */
export function overlayHlsFile(streamKey: string, file: string): string | null {
  if (!isOverlayStreamKey(streamKey)) return null;
  if (file !== "index.m3u8" && !/^segment-\d+\.ts$/.test(file)) return null;
  return path.join(overlayHlsDir(streamKey), file);
}

/** Read one HLS file from the overlay bridge; null when it is not ready. */
export function readOverlayHlsFile(streamKey: string, file: string): Buffer | null {
  const target = overlayHlsFile(streamKey, file);
  if (!target) return null;
  try {
    return fs.readFileSync(target);
  } catch {
    return null;
  }
}

/** Whether the overlay bridge has written a manifest recently enough to be live. */
export function overlayManifestFresh(streamKey: string, maxAgeMs = 8_000): boolean {
  try {
    return Date.now() - fs.statSync(path.join(overlayHlsDir(streamKey), "index.m3u8")).mtimeMs < maxAgeMs;
  } catch {
    return false;
  }
}

/**
 * Start (or confirm) the overlay bridge for one station. Returns ok when the
 * overlay is off too — the caller only asked whether the picture is ready.
 */
export async function ensureOverlayHls(
  stationId: string,
  streamKey: string,
  engineInput: VideoEngine | string = VIDEO_ENGINE.id
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!isOverlayStreamKey(streamKey)) return { ok: false, error: "Invalid stream key." };
  const engine = normalizeVideoEngine(engineInput);
  const settings = await getOverlaySettings(stationId);
  if (!settings.enabled) return { ok: true };
  if (!fs.existsSync(/* turbopackIgnore: true */ BIN.ffmpeg)) {
    return {
      ok: false,
      error: `ffmpeg is required for the lower third (expected at ${BIN.ffmpeg}).`,
    };
  }
  const fontFile = overlayFontFile();
  if (!fontFile) {
    return {
      ok: false,
      error:
        "No TrueType font was found for the lower third. Install fonts-dejavu-core (or the Liberation fonts) on the server and try again.",
    };
  }
  if (!ingestRunning(engine)) {
    return { ok: false, error: "The video ingest server is not running." };
  }

  const dir = overlayHlsDir(streamKey);
  const pidFile = path.join(dir, OVERLAY_HLS_PID);
  const running = readPidAt(pidFile);
  if (running && alive(running)) return { ok: true };

  const now = Date.now();
  const attempts = (globalVt.__lsiOverlayHlsAt ??= {});
  if (attempts[streamKey] && now - attempts[streamKey] < OVERLAY_HLS_RETRY_MS) {
    // Same cooldown as the Red5 Free bridge: an encoder that has not connected
    // yet must not turn every viewer poll into a new ffmpeg.
    return { ok: true };
  }
  attempts[streamKey] = now;

  try {
    // The text file must exist before ffmpeg starts: drawtext with reload=1
    // fails to open a missing textfile, and the first picture would have no
    // lower third.
    await refreshOverlayText(stationId, { force: true });
    const filter = buildOverlayFilter({
      textFile: overlayTextPath(stationId),
      position: settings.position,
      style: settings.style,
      fontFile,
    });
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const log = path.join(dir, "ffmpeg.log");
    const fd = fs.openSync(log, "a");
    let child: ChildProcess;
    try {
      child = spawnCapped(
        BIN.ffmpeg,
        [
          "-hide_banner",
          "-loglevel", "warning",
          "-nostdin",
          "-fflags", "+genpts",
          "-i", rtmpLoopbackUrl(engine, streamKey),
          "-map", "0:v:0?",
          "-map", "0:a:0?",
          // The plain bridge copies the video stream untouched; text can only be
          // drawn on a decoded picture, hence the encode below.
          "-vf", filter,
          "-c:v", "libx264",
          "-preset", "veryfast",
          "-tune", "zerolatency",
          "-pix_fmt", "yuv420p",
          "-g", "60",
          "-max_muxing_queue_size", "1024",
          "-c:a", "aac",
          "-b:a", "128k",
          "-ar", "48000",
          "-f", "hls",
          "-hls_time", "2",
          "-hls_list_size", "6",
          "-hls_flags", "delete_segments+omit_endlist+independent_segments",
          "-hls_segment_filename", path.join(dir, "segment-%05d.ts"),
          "-y",
          path.join(dir, "index.m3u8"),
        ],
        { cwd: dir, detached: true, stdio: ["ignore", fd, fd], env: process.env },
        // Its own cap key: the plain Red5 Free bridge and this one can both be
        // running for the same key and must not share one cgroup.
        {
          key: `${streamKey}-overlay`,
          kind: "video",
          onNote: (note) => {
            try {
              fs.appendFileSync(log, `${note}\n`);
            } catch {
              /* best effort */
            }
          },
        }
      );
    } finally {
      fs.closeSync(fd);
    }
    child.once("error", (err) => {
      try {
        fs.appendFileSync(log, `[panel] failed to start ffmpeg: ${err.message}\n`);
      } catch {
        /* best-effort log */
      }
    });
    child.once("exit", () => {
      try {
        if (readPidAt(pidFile) === child.pid) fs.rmSync(pidFile, { force: true });
      } catch {
        /* ignore */
      }
    });
    child.unref();
    if (child.pid) fs.writeFileSync(pidFile, String(child.pid));
    return { ok: true };
  } catch (err) {
    return { ok: false, error: `Could not start the lower-third bridge: ${(err as Error).message}` };
  }
}

/** Stop one station's overlay bridge — used when the overlay is switched off or the key rotates. */
export function stopOverlayHls(streamKey: string): void {
  if (!isOverlayStreamKey(streamKey)) return;
  const pidFile = path.join(overlayHlsDir(streamKey), OVERLAY_HLS_PID);
  const pid = readPidAt(pidFile);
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
    // The directory goes with the process: stale segments must never be served
    // as a picture after the overlay was switched off or the key rotated.
    fs.rmSync(overlayHlsDir(streamKey), { recursive: true, force: true });
  } catch {
    /* ignore */
  }
  // A bridge stopped on purpose must not make the next start wait out the
  // cooldown that protects against a publish that has not arrived yet.
  if (globalVt.__lsiOverlayHlsAt) delete globalVt.__lsiOverlayHlsAt[streamKey];
}

/**
 * Wait for a freshly started bridge to write its first manifest. The video
 * route calls this on the first manifest request after a start: without the
 * wait the viewer's player takes one 404 before the lower third is ready.
 */
export async function waitForOverlayManifest(streamKey: string, timeoutMs = 6_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (overlayManifestFresh(streamKey)) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

/** Red5 Free's liveness is the freshness of the HLS bridge's manifest. */
async function red5FreeStatus(streamKey: string): Promise<VideoStatus> {
  const start = ensureRed5FreeHls(streamKey);
  const live = start.ok && red5FreeManifestFresh(streamKey);
  return {
    ...OFFLINE,
    live,
    publisher: live ? videoPathFor(streamKey) : null,
    ingestUp: ingestRunning("red5free"),
  };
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
  dir: string,
  engineInput: VideoEngine = VIDEO_ENGINE.id
): string {
  const engine = normalizeVideoEngine(engineInput);
  if (engine === "red5free") {
    // The bridge writes its segments beside index.m3u8, so the panel-relative
    // name is already the whole `?file=` value.
    return rewriteHlsPlaylist(body, { stationId, stationPath: "", dir: "" });
  }
  if (engine === "nginx") {
    // nginx-rtmp writes /hls/<stream>.m3u8 and <stream>-<seq>.ts segments.
    return rewriteHlsPlaylist(body, { stationId, stationPath: "hls", dir: "" });
  }
  if (engine === "srs" || engine === "red5") {
    // Both write /live/<stream>.m3u8 and relative segments in the same folder;
    // SRS names them <stream>-<seq>.ts and Red5 <stream>_<seq>.ts.
    return rewriteHlsPlaylist(body, { stationId, stationPath: "live", dir: "" });
  }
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
  streamKey: string,
  engineInput: VideoEngine | string = VIDEO_ENGINE.id
): { ok: true } | { ok: false; error: string } {
  if (!videoAvailabilities().ffmpeg) {
    return {
      ok: false,
      error: `ffmpeg is not installed on this server (expected at ${BIN.ffmpeg}).`,
    };
  }
  const engine = normalizeVideoEngine(engineInput);
  stopTestSignal(stationId);
  const target = rtmpLoopbackUrl(engine, streamKey);
  const dir = stationDir(stationId);
  fs.mkdirSync(path.join(dir, "logs"), { recursive: true });
  const fd = fs.openSync(path.join(dir, "logs", "videosig.log"), "a");
  const child = spawnCapped(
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
    { cwd: dir, detached: true, stdio: ["ignore", fd, fd], env: process.env },
    // A test signal is the one process an operator starts on a hunch; it gets a
    // cap like any other engine so "try it" cannot be what takes the host down.
    { key: stationId, kind: "ffmpeg" }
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

export function ingestLogTail(
  engineInput: VideoEngine | string = VIDEO_ENGINE.id,
  lines = 40
): string | null {
  try {
    return fs
      .readFileSync(enginePaths(normalizeVideoEngine(engineInput)).logFile, "utf8")
      .split("\n")
      .filter(Boolean)
      .slice(-lines)
      .join("\n");
  } catch {
    return null;
  }
}
