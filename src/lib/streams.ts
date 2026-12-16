import { execFileSync, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer, connect, type Socket } from "node:net";
import fs from "node:fs";
import path from "node:path";
import { eq, inArray } from "drizzle-orm";
import { db } from "./db";
import { stations } from "./schema";
import { panelLicensePro } from "./panel-license";
import {
  ENGINE_INFO,
  engineLabel,
  isHlsEngine,
  isIcecastFamily,
  isShoutcastFamily,
  isVideoEngine,
  type EngineReport,
  type EngineStatus,
  type EngineTrouble,
} from "./engines";
import { HD_BITRATE, HD_SAMPLE_RATE } from "./station-limits";
import { spawnCapped, type EngineKind } from "./engine-limits";
import { hlsLadderFor, hlsMasterPlaylist } from "./hls-ladder";
import { relayPassword } from "./relays";
import { icecastAdminRoot, icecastWebRoot } from "./engine-web";
import type { StationRow } from "./types";

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

function writableBase(): string {
  const preferred = "/var/lib/letsstreamit";
  try {
    fs.mkdirSync(path.join(preferred, ".probe"), { recursive: true });
    fs.rmSync(path.join(preferred, ".probe"), { recursive: true, force: true });
    return preferred;
  } catch {
    // A read-only runtime (a Worker, a locked-down container) cannot create
    // either directory. Importing this module must still succeed for the
    // pages that only read metadata; the functions that need a directory
    // create it themselves and surface the error at the point of use.
    return path.join(process.cwd(), ".data", "letsstreamit");
  }
}

export const BASE_DIR = writableBase();
export const MEDIA_ROOT = path.join(BASE_DIR, "media");
export const RUNTIME_ROOT = path.join(BASE_DIR, "stations");

export function mediaDir(stationId: string): string {
  const dir = path.join(MEDIA_ROOT, stationId);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function stationDir(stationId: string): string {
  const dir = path.join(RUNTIME_ROOT, stationId);
  fs.mkdirSync(path.join(dir, "logs"), { recursive: true });
  return dir;
}

/** The manifest filename every HLS player asks for. */
export const HLS_AUDIO_ENTRY = "index.m3u8";

/**
 * Where the HLS packager writes one station's manifest and segments. Kept under
 * the station's runtime directory, beside the engine config and logs, so
 * deleting a station removes its HLS output with everything else.
 */
export function hlsAudioDir(stationId: string): string {
  const dir = path.join(stationDir(stationId), "hls");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Where the AutoDJ records the file it is playing right now. Liquidsoap writes
 * it (`nowPlayingTracker` below) and `src/lib/nowplaying.ts` reads it as the
 * last-resort now-playing source, so the name lives here where both sides see
 * it. Cleared every time the AutoDJ starts, so a file left behind by an earlier
 * run can never be mistaken for the current track.
 */
export function nowPlayingStateFile(stationId: string): string {
  return path.join(stationDir(stationId), "nowplaying.txt");
}

try {
  fs.mkdirSync(MEDIA_ROOT, { recursive: true });
  fs.mkdirSync(RUNTIME_ROOT, { recursive: true });
} catch {
  // Read-only runtime: leave the paths defined and let the engine functions
  // that actually write to them fail with their own errors.
}

// ---------------------------------------------------------------------------
// Engine binaries
// ---------------------------------------------------------------------------

// Keyed by engine id (src/lib/engines.ts), because `engineReport()` below looks
// each engine's binary up by the id it was given — a differently spelled key
// would silently report an installed engine as missing.
export const BIN: Record<string, string> = {
  icecast: process.env.ICECAST_BIN || "/usr/bin/icecast2",
  // Icecast KH — Karl Heyes' fork, built from source into its own prefix so it
  // can sit next to the distribution's Icecast 2 (see install.sh).
  "icecast-kh": process.env.ICECAST_KH_BIN || "/opt/icecast-kh/bin/icecast",
  // Rocket Streaming Audio Server (RSAS) — the official x86_64 Linux build is
  // unpacked into /opt/rsas by install.sh.
  rsas: process.env.RSAS_BIN || "/opt/rsas/rsas",
  // HLS does not have a server binary of its own: an Icecast origin carries the
  // source, and ffmpeg packages that origin into Apple HLS segments.
  ffmpeg: process.env.FFMPEG_BIN || "/usr/bin/ffmpeg",
  liquidsoap: process.env.LIQUIDSOAP_BIN || "/usr/bin/liquidsoap",
  shoutcast: process.env.SHOUTCAST_BIN || "/opt/shoutcast/sc_serv",
  // Shoutcast DNAS 1.9.8 (2007, 32-bit x86 ELF) — the legacy engine.
  shoutcast1: process.env.SHOUTCAST1_BIN || "/opt/shoutcast1/sc_serv",
};

/** One probe's answer: why the binary will not run, and the loader when that is why. */
export type EngineProbe = { trouble: EngineTrouble | null; interpreter?: string };

/**
 * The interpreter of a 32-bit little-endian ELF, or null for everything else.
 *
 * Only the legacy 32-bit Shoutcast needs this check: every 64-bit engine the
 * panel installs has its loader on any host that can run the panel. Returning
 * null for 64-bit, static, script, malformed or unreadable files deliberately
 * leaves the decision to `spawn`; a parser limitation must never mark an
 * installed engine unavailable.
 */
function elfInterpreter(bin: string): string | null {
  let fd: number | undefined;
  try {
    fd = fs.openSync(bin, "r");
    const head = Buffer.alloc(52);
    if (fs.readSync(fd, head, 0, head.length, 0) !== head.length) return null;
    if (head[0] !== 0x7f || head[1] !== 0x45 || head[2] !== 0x4c || head[3] !== 0x46) {
      return null;
    }
    if (head[4] !== 1 || head[5] !== 1) return null; // ELF32, little-endian
    const phoff = head.readUInt32LE(28);
    const phentsize = head.readUInt16LE(42);
    const phnum = head.readUInt16LE(44);
    // A real binary has a handful of program headers; past a page it is a
    // malformed file, and `spawn` is a better judge of that than this parser.
    if (phoff < 52 || phentsize < 32 || phnum === 0 || phnum > 128) return null;
    const table = Buffer.alloc(phnum * phentsize);
    if (fs.readSync(fd, table, 0, table.length, phoff) !== table.length) return null;
    for (let at = 0; at < table.length; at += phentsize) {
      if (table.readUInt32LE(at) !== 3) continue; // PT_INTERP
      const offset = table.readUInt32LE(at + 4);
      const size = table.readUInt32LE(at + 16);
      if (offset === 0 || size === 0 || size > 4096) return null;
      const raw = Buffer.alloc(size);
      if (fs.readSync(fd, raw, 0, size, offset) !== size) return null;
      const end = raw.indexOf(0);
      const value = raw.toString("utf8", 0, end === -1 ? raw.length : end);
      return value.startsWith("/") ? value : null;
    }
    return null;
  } catch {
    return null;
  } finally {
    // Only a descriptor this function opened reaches here, and closing it cannot
    // fail; the guard covers the path where `openSync` itself threw.
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/**
 * Probe an engine binary once. Existing is not the same as runnable: a copy,
 * an archive extraction or an upload can drop the executable bit, and a 32-bit
 * ELF can be executable while its loader is absent. The probe distinguishes
 * both from "not installed" because the fixes differ; it never throws, so a
 * restricted filesystem still lets the dashboard render.
 *
 * Exported so scripts/verify-engine-probe.ts can drive it with synthetic ELFs
 * instead of requiring an engine to be installed on the test host.
 */
export function probeEngine(bin: string): EngineProbe {
  if (!bin) return { trouble: "missing" };
  // `existsSync` answers false for anything it cannot see, so a restricted
  // filesystem reads as missing instead of throwing out of a page render.
  if (!fs.existsSync(bin)) return { trouble: "missing" };
  try {
    fs.accessSync(bin, fs.constants.X_OK);
  } catch {
    return { trouble: "not-executable" };
  }
  // The kernel checks execute permission on the interpreter too, so a loader
  // that is present but not executable fails the same way a missing one does.
  const interpreter = elfInterpreter(bin) ?? undefined;
  if (interpreter) {
    try {
      fs.accessSync(interpreter, fs.constants.X_OK);
    } catch {
      return { trouble: "missing-loader", interpreter };
    }
  }
  return { trouble: null, interpreter };
}

/** Why an engine binary would not run, or null when it will. */
function engineTrouble(bin: string): EngineTrouble | null {
  return probeEngine(bin).trouble;
}

/**
 * The two binaries HLS needs, in the order an operator should repair them.
 * HLS is an output format rather than a standalone server: the Icecast origin
 * accepts the source and Liquidsoap publishes to it, while ffmpeg reads that
 * mount and writes the segments. Reporting only one of the two as "the HLS
 * binary" would make a missing packager look like a broken origin.
 */
function hlsProbe(): EngineProbe {
  const origin = probeEngine(BIN.icecast);
  if (origin.trouble) return origin;
  return probeEngine(BIN.ffmpeg);
}

function hlsBinaryLabel(): string {
  return `${BIN.icecast} + ${BIN.ffmpeg}`;
}

/** The binary (or, for HLS, the two binaries) each engine runs. */
export function enginePaths(): Record<string, string> {
  return Object.fromEntries(
    ENGINE_INFO.map((info) => [info.id, info.id === "hls" ? hlsBinaryLabel() : BIN[info.id]])
  );
}

export function engineAvailabilities(): Record<string, boolean> {
  return Object.fromEntries(
    ENGINE_INFO.map((info) => [
      info.id,
      info.id === "hls" ? hlsProbe().trouble === null : engineTrouble(BIN[info.id]) === null,
    ])
  );
}

/**
 * The engine facts the New station form shows before a station exists: each
 * audio engine, whether its binary can start, and the reason when it cannot.
 * Unlike `engineReport()` this does no version probe, so loading the form does
 * not execute the AutoDJ just to draw one dropdown.
 */
export function engineStatuses(): EngineStatus[] {
  return ENGINE_INFO.map((info) => {
    const binary = info.id === "hls" ? hlsBinaryLabel() : BIN[info.id];
    const probe = info.id === "hls" ? hlsProbe() : probeEngine(binary);
    return {
      id: info.id,
      label: info.label,
      present: probe.trouble === null,
      trouble: probe.trouble,
      binary,
      interpreter: probe.interpreter,
    };
  });
}

/**
 * Why Icecast KH is not usable, in the operator's terms: the path that was
 * probed, and whether it is absent or present and not executable.
 *
 * Exported because it is pure wording over one path, and the two states have to
 * stay apart: "not installed" sends an operator to the installer, while a file
 * that is there without its executable bit needs `chmod +x` and nothing more.
 */
export function icecastKhMissingSentence(binary: string): string {
  const probe = probeEngine(binary);
  if (probe.trouble === "not-executable") {
    return (
      `Icecast KH is installed at ${binary} but cannot be run: the file is there without its executable bit ` +
      `(a copy, an archive or an upload drops it). Fix it with \`chmod +x ${binary}\` — nothing needs reinstalling.`
    );
  }
  if (probe.trouble === "missing-loader") {
    const loader = probe.interpreter || "/lib/ld-linux.so.2";
    return (
      `Icecast KH is installed at ${binary} but cannot run: its runtime loader ${loader} is missing. ` +
      `Install the matching C library (libc6-i386 on Debian/Ubuntu for a 32-bit build) or rebuild the fork ` +
      `on this host, then restart the panel. ICECAST_KH_BIN can point at another build.`
    );
  }
  return (
    `Icecast KH is not installed on this server — this station's engine needs ${binary}, which install.sh ` +
    `builds from the Karl Heyes fork. Re-run the installer to add it (it keeps the build's own output at ` +
    `/opt/icecast-kh/install.log, which is where a failed build says why), or point ICECAST_KH_BIN at your own build.`
  );
}

/**
 * Why the legacy 1.9.8 engine cannot start, in the operator's terms.
 *
 * The important distinction is the third case: the binary is present and
 * executable, but it is an i386 ELF whose `/lib/ld-linux.so.2` is absent on a
 * 64-bit host. Saying "not installed" there sends an operator to reinstall a
 * file that is already on disk; the fix is the 32-bit runtime that install.sh
 * installs as `libc6-i386`, `glibc.i686` or `glibc-32bit`.
 */
export function shoutcast1TroubleSentence(binary: string): string {
  const probe = probeEngine(binary);
  if (probe.trouble === "not-executable") {
    return (
      `Shoutcast DNAS 1.9.8 is installed at ${binary} but cannot be run: the file is there without its executable bit. ` +
      `Fix it with \`chmod +x ${binary}\` — nothing needs reinstalling.`
    );
  }
  if (probe.trouble === "missing-loader") {
    const loader = probe.interpreter || "/lib/ld-linux.so.2";
    return (
      `Shoutcast DNAS 1.9.8 is installed at ${binary} but cannot run: its 32-bit loader ${loader} is missing. ` +
      `Install 32-bit glibc — libc6-i386 on Debian/Ubuntu, glibc.i686 on RHEL/Fedora, glibc-32bit on openSUSE — ` +
      `then restart the panel, or point SHOUTCAST1_BIN at a binary that runs.`
    );
  }
  return (
    `Shoutcast DNAS 1.9.8 is not installed on this server — this station's engine needs ${binary}, a 32-bit binary ` +
    `that also requires 32-bit libc (libc6-i386 or glibc.i686). Re-run the installer to add it.`
  );
}

/**
 * The Liquidsoap release this panel's playlist contract relies on.
 *
 * 2.4.6 fixed a watched-playlist reload race that can hand back an entry the
 * engine has already played, and 2.4.0 fixed a prefetch started just after a
 * reload restarting the list from its head. Both faults look identical from the
 * outside — a station that keeps replaying the track it just finished, however
 * often the panel rewrites the file — and neither can be worked around from the
 * panel's side of the file. Ubuntu 22.04 packages 2.0.2 and Debian 12 packages
 * 2.1.3, which is why this is reported rather than assumed.
 */
export const LIQUIDSOAP_RECOMMENDED = "2.4.6";

/**
 * The release that moved source callbacks onto the sources themselves, and made
 * their `synchronous` argument mandatory.
 *
 * Below it a handler is registered through the `source` namespace —
 * `source.on_track(src, f)` — with the handler as the only argument, and it is
 * the spelling this panel has always emitted. From 2.4 that namespace no longer
 * carries the callbacks (its `source` is a source constructor instead), so the
 * old line is a **type error** on the engine: a station that was upgraded to
 * 2.4 answers `Error 5: this value has no method `on_track`` and the AutoDJ
 * never starts. The handler moved to the source (`src.on_track(…)`) and gained a
 * `synchronous` argument the 2.4.6 reference prints as required. Passing it
 * explicitly would also be correct if a later release makes it optional again,
 * which is why the split below is a lower bound rather than an equality.
 */
export const LIQUIDSOAP_SOURCE_METHOD_CALLBACKS = "2.4.0";

/**
 * The release that deprecated `!r` for reading a reference, in favour of calling
 * it: `r()`.
 *
 * Both spellings work from 2.2, but the old one prints a warning per use — and
 * the AutoDJ reads its queue a dozen times — so an engine log on 2.2+ fills with
 * "the notation !x for references is deprecated, please use x() instead" for a
 * script that is otherwise correct. Below 2.2 the call form is not a reference
 * read at all (`Error 5: this value has type ref(_)`), so this is a real split,
 * not cosmetics. `r := v` is unchanged: it stays an assignment everywhere.
 */
export const LIQUIDSOAP_REFERENCE_CALLS = "2.2.0";

/**
 * The release that took `fallback`'s per-branch settings off the call and put
 * them on the sources: `track_sensitive` is no longer an argument.
 *
 * From 2.5 the old line is a **type error** — `Cannot apply that parameter
 * because the function … has no argument labeled "track_sensitive"` — and the
 * whole script is refused, so the station never starts. The translation is
 * documented per parameter: a source that should not be cut into mid-track
 * keeps the default (only file-like sources wait for the end of a track, which
 * is what the AutoDJ wants), and one that may be entered immediately says so
 * on itself, `live.{track_sensitive = false}`. Bare `fallback([a, b])` is
 * accepted by 2.0 through 2.4 too, but there it means `track_sensitive=true`
 * for *every* child, so the handover line still needs its own spelling below
 * 2.5.
 */
export const LIQUIDSOAP_METHOD_COMPOSITION = "2.5.0";

/**
 * The release whose `string` renders any value, where `string_of` had done it.
 *
 * 2.4 answers `Error 4: Undefined variable string_of` — the whole script, so the
 * station is silent — and `string` alone is not a drop-in below 2.4, where it
 * still means "this is already a string" (`(string) -> string`, and passing an
 * int is a type error). Both spellings are one call, so the split costs a word.
 */
export const LIQUIDSOAP_GENERIC_STRING = "2.4.0";

export type LiquidsoapInfo = {
  /** What `liquidsoap --version` printed, "" when it could not be read. */
  version: string;
  /** The release above. */
  recommended: string;
  /** True when a version was read and it is older than `recommended`. */
  outdated: boolean;
  /** The binary this panel would run. */
  binary: string;
  /** What to do about it, or "" when there is nothing to do. */
  note: string;
};

/** Numeric compare of dotted versions ("2.4.6"); a missing part counts as 0. */
export function compareVersions(a: string, b: string): number {
  const left = a.split(".").map((part) => Number.parseInt(part, 10) || 0);
  const right = b.split(".").map((part) => Number.parseInt(part, 10) || 0);
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  return 0;
}

// Spawning `liquidsoap --version` on every read would do it once per dashboard
// poll on the Environment screen; the answer cannot change under a running
// install unless somebody upgrades it, so it is cached briefly.
let liquidsoapCache: { at: number; value: LiquidsoapInfo } | null = null;
const LIQUIDSOAP_CACHE_MS = 5 * 60_000;

/** Which Liquidsoap this server runs, and whether it is current enough. */
export function liquidsoapInfo(): LiquidsoapInfo {
  const now = Date.now();
  if (liquidsoapCache && now - liquidsoapCache.at < LIQUIDSOAP_CACHE_MS) return liquidsoapCache.value;
  const binary = BIN.liquidsoap;
  let version = "";
  if (fs.existsSync(/* turbopackIgnore: true */ binary)) {
    try {
      const out = execFileSync(/* turbopackIgnore: true */ binary, ["--version"], {
        encoding: "utf8",
        timeout: 5000,
        stdio: ["ignore", "pipe", "ignore"],
      });
      version = /[Ll]iquidsoap\s+v?(\d[\d.]*)/.exec(out)?.[1] ?? "";
    } catch {
      // A binary that will not answer is reported as "installed, version
      // unknown" rather than as missing — it may still stream.
      version = "";
    }
  }
  const outdated = version !== "" && compareVersions(version, LIQUIDSOAP_RECOMMENDED) < 0;
  const value: LiquidsoapInfo = {
    version,
    recommended: LIQUIDSOAP_RECOMMENDED,
    outdated,
    binary,
    note: outdated
      ? `Liquidsoap ${version} predates ${LIQUIDSOAP_RECOMMENDED}, which fixes the watched-playlist race that replays a track the AutoDJ has already played (2.4.0 fixed a prefetch starting the list over). Both are engine faults the panel cannot work around, so stations here may repeat a song until it is upgraded.`
      : "",
  };
  liquidsoapCache = { at: now, value };
  return value;
}

/**
 * The Environment roll call — the same checks as `engineAvailabilities`, but
 * named and with the path that was actually probed, so a missing engine reads
 * as a fact about this server rather than as an internal id. The binary paths
 * honour the `ICECAST_BIN` / `LIQUIDSOAP_BIN` / `SHOUTCAST_BIN` /
 * `SHOUTCAST1_BIN` overrides, which is why the report is built here and not in
 * the component. See src/lib/engines.ts for the names.
 */
export function engineReport(): EngineReport[] {
  const autoDj = liquidsoapInfo();
  return ENGINE_INFO.map((info) => {
    const binary = info.id === "hls" ? hlsBinaryLabel() : BIN[info.id];
    const probe = info.id === "hls" ? hlsProbe() : probeEngine(binary);
    return {
      id: info.id,
      label: info.label,
      present: probe.trouble === null,
      trouble: probe.trouble,
      binary,
      needs: info.needs,
      // The interpreter is what turns "the file exists" into "the kernel can
      // start it" for a 32-bit binary on a 64-bit host.
      interpreter: probe.interpreter,
      // Only the AutoDJ has a version worth reading: it is the one engine whose
      // release decides whether the panel's rotation file is safe to watch.
      ...(info.id === "liquidsoap" ? { version: autoDj.version, note: autoDj.note } : {}),
    };
  });
}

/**
 * The engine families, re-exported here because this is the module every caller
 * already imports them from.
 *
 *  - `isShoutcast` — DNAS v2 and the legacy 1.9.8: no mount name, one stream at
 *    `/`, a built-in status page, and the same Icecast-source protocol
 *    Liquidsoap publishes through.
 *  - `isIcecast` — Icecast 2, Icecast KH and RSAS. One source protocol, one
 *    status JSON and one mount model; only the binary (and, for RSAS, the
 *    generated config vocabulary) differs.
 *  - `isVideoEngine` — the MediaMTX, SRS, Red5 Free, Red5 Pro or NGINX RTMP ingest a live-video station is served by.
 *
 * The definitions are pure and live in src/lib/engines.ts, so a client component
 * can ask the same question without pulling in `fs`.
 */
const isIcecast = isIcecastFamily;
const isShoutcast = isShoutcastFamily;

export { isIcecast, isShoutcast, isVideoEngine };

function resolveIcecastOwner(): { user: string; group: string } | null {
  if (typeof process.getuid !== "function" || process.getuid() !== 0) return null;
  try {
    const passwd = fs.readFileSync("/etc/passwd", "utf8");
    const group = fs.readFileSync("/etc/group", "utf8");
    // Debian icecast2 package: user "icecast2", group "icecast"
    const u = passwd.split("\n").find((l) => l.startsWith("icecast2:"));
    const g =
      group.split("\n").find((l) => l.startsWith("icecast:")) ??
      group.split("\n").find((l) => l.startsWith("icecast2:"));
    if (u && g) return { user: u.split(":")[0], group: g.split(":")[0] };
  } catch {
    /* ignore */
  }
  return null;
}

function chownRecursive(target: string, user: string, group: string): void {
  try {
    execFileSync("chown", ["-R", `${user}:${group}`, target], { stdio: "ignore" });
  } catch {
    /* best effort */
  }
}

// ---------------------------------------------------------------------------
// In-memory runtime registry (survives route calls, dies with server)
// ---------------------------------------------------------------------------

type Runtime = {
  server?: ChildProcess;
  autodj?: ChildProcess;
  /** The ffmpeg supervisor for an HLS station; undefined for every other engine. */
  hls?: ChildProcess;
  restarts: number;
  lastRestartAt: number;
};

const globalRt = globalThis as unknown as {
  __lsiRt?: Map<string, Runtime>;
  __lsiBoot?: boolean;
};

function registry(): Map<string, Runtime> {
  if (!globalRt.__lsiRt) globalRt.__lsiRt = new Map();
  return globalRt.__lsiRt;
}

function rt(stationId: string): Runtime {
  const r = registry();
  if (!r.has(stationId)) r.set(stationId, { restarts: 0, lastRestartAt: 0 });
  return r.get(stationId)!;
}

// ---------------------------------------------------------------------------
// Port allocation
// ---------------------------------------------------------------------------

export async function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = createServer();
    srv.once("error", () => resolve(false));
    srv.listen(port, "0.0.0.0", () => {
      srv.close(() => resolve(true));
    });
  });
}

export async function allocatePort(min: number, max: number): Promise<number> {
  const rows = await db().select({ port: stations.port }).from(stations);
  const used = new Set(rows.map((r) => r.port));
  for (let p = min; p <= max; p++) {
    if (used.has(p)) continue;
    if (await portFree(p)) return p;
  }
  throw new Error(`No free ports in range ${min}-${max}`);
}

// ---------------------------------------------------------------------------
// Config generation
// ---------------------------------------------------------------------------

function randomPassword(len = 16): string {
  return randomBytes(len).toString("base64url").slice(0, len);
}

export function newSourcePassword(): string {
  return randomPassword(18);
}

export function normalizeMount(mount: string): string {
  let m = mount.trim();
  if (!m.startsWith("/")) m = "/" + m;
  if (!m) m = "/stream";
  return m;
}

/**
 * Validate a mount name. The mount is interpolated into the generated Icecast
 * XML and (quoted) into the Liquidsoap script that the panel executes, so it is
 * restricted to the characters an Icecast mount legitimately needs — a quote,
 * parenthesis, newline or backslash could otherwise break out of the generated
 * configuration.
 */
export function mountIssues(mount: string): string | null {
  if (!mount.startsWith("/")) return "Mount must start with /.";
  if (mount.length > 64) return "Mount must be 64 characters or fewer.";
  if (!/^\/[A-Za-z0-9._/-]*$/.test(mount)) {
    return "Mount may only contain letters, numbers, dots, dashes, underscores and slashes.";
  }
  if (mount.split("/").some((segment) => segment === "." || segment === "..")) {
    return "Mount may not contain '.' or '..' path segments.";
  }
  return null;
}

/**
 * Make a value safe to embed inside a quoted string in a generated config
 * file (Liquidsoap script, Shoutcast ini): quotes, backslashes and line breaks
 * are replaced with spaces instead of being able to close the string.
 */
export function configSafe(value: string | null | undefined, max = 200): string {
  return (value || "")
    .replace(/[\r\n\t"\\]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

// ---------------------------------------------------------------------------
// TLS (Icecast HTTPS listeners)
// ---------------------------------------------------------------------------

/**
 * The port a station's direct HTTPS listener answers on.
 *
 * Icecast 2 and RSAS get a second listen-socket there (`<ssl>1</ssl>` for
 * Icecast, `<tls>1</tls>` for RSAS). Icecast KH has no such socket: it looks at
 * the first bytes of every connection and upgrades the ones that begin with a
 * TLS handshake (`connection_peek` in its connection.c), so once
 * `<paths><ssl-certificate>` is set its *station* port answers https as well as
 * http. A second socket on KH only earns `unknown node "ssl" parsing
 * "listen-socket"` in its log.
 */
export function sslPortFor(st: { port: number; engine?: string | null }): number {
  return st.engine === "icecast-kh" ? st.port : st.port + 10000;
}

/**
 * Ensures a TLS certificate exists for Icecast's SSL listener.
 * Icecast 2.4.4 reads BOTH cert and key from one combined PEM at the
 * `<ssl-certificate>` path — so we always materialize a combined file.
 * Honors ICECAST_TLS_CERT / ICECAST_TLS_KEY, otherwise uses an active
 * Let's Encrypt certificate issued from Admin → SSL, otherwise generates a
 * self-signed pair once under the runtime dir (needs `openssl` on PATH).
 */
function writePrivateSync(file: string, data: string, mode = 0o600): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data, { mode });
  // `mode` only applies when the file is created; tighten files left by an
  // older release every time.
  try {
    fs.chmodSync(file, mode);
  } catch {
    /* filesystems without POSIX modes */
  }
}

export function ensureTlsCerts(): { cert: string; key: string; pem: string } | null {
  const envCert = process.env.ICECAST_TLS_CERT;
  const envKey = process.env.ICECAST_TLS_KEY;
  if (envCert && fs.existsSync(envCert)) {
    if (!envKey || envKey === envCert || !fs.existsSync(envKey)) {
      return { cert: envCert, key: envCert, pem: envCert };
    }
    try {
      const dir = path.join(RUNTIME_ROOT, "certs");
      fs.mkdirSync(dir, { recursive: true });
      const combined = path.join(dir, "combined.pem");
      writePrivateSync(
        combined,
        `${fs.readFileSync(envCert, "utf8").trim()}\n${fs.readFileSync(envKey, "utf8").trim()}\n`
      );
      return { cert: envCert, key: envKey, pem: combined };
    } catch {
      return { cert: envCert, key: envCert, pem: envCert };
    }
  }
  const dir = path.join(RUNTIME_ROOT, "certs");
  // Prefer an active Let's Encrypt pair issued from Admin → SSL: publicly
  // trusted by browsers and streaming clients alike.
  const acmePem = path.join(dir, "letsencrypt", "current.pem");
  try {
    const meta = JSON.parse(
      fs.readFileSync(path.join(dir, "letsencrypt", "current.json"), "utf8")
    ) as { notAfter?: string };
    if (meta.notAfter && Date.parse(meta.notAfter) > Date.now() && fs.existsSync(acmePem)) {
      const owner = resolveIcecastOwner();
      if (owner) {
        try {
          execFileSync("chown", ["-R", `${owner.user}:${owner.group}`, path.dirname(acmePem)], {
            stdio: "ignore",
          });
        } catch {
          /* best effort */
        }
      }
      return { cert: acmePem, key: acmePem, pem: acmePem };
    }
  } catch {
    /* no active ACME certificate — fall through to self-signed */
  }
  const cert = path.join(dir, "server.crt");
  const key = path.join(dir, "server.key");
  const pem = path.join(dir, "server.pem");
  if (fs.existsSync(pem) && fs.existsSync(cert) && fs.existsSync(key)) {
    for (const file of [pem, key]) {
      try {
        fs.chmodSync(file, 0o600);
      } catch {
        /* best effort */
      }
    }
    return { cert, key, pem };
  }
  try {
    fs.mkdirSync(dir, { recursive: true });
    execFileSync(
      "openssl",
      [
        "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "730",
        "-subj", "/CN=letsstreamit.local",
        "-keyout", key,
        "-out", cert,
      ],
      { stdio: "ignore" }
    );
    // Icecast 2.4.4 loads cert AND private key from this single file.
    writePrivateSync(
      pem,
      `${fs.readFileSync(cert, "utf8").trim()}\n${fs.readFileSync(key, "utf8").trim()}\n`
    );
    try {
      fs.chmodSync(key, 0o600);
    } catch {
      /* best effort */
    }
    const owner = resolveIcecastOwner();
    if (owner) {
      try {
        execFileSync("chown", ["-R", `${owner.user}:${owner.group}`, dir], { stdio: "ignore" });
      } catch {
        /* best effort */
      }
    }
    console.log("[tls] generated self-signed certificate for Icecast listeners");
    return { cert, key, pem };
  } catch (err) {
    console.warn("[tls] certificate generation failed:", (err as Error).message);
    return null;
  }
}

/** True when something (the TLS listener) accepts connections on the port. */
export function probePort(port: number, host = "127.0.0.1", timeoutMs = 500): Promise<boolean> {
  return new Promise((resolve) => {
    const sock: Socket = connect({ port, host });
    const done = (ok: boolean) => {
      sock.removeAllListeners();
      sock.destroy();
      resolve(ok);
    };
    sock.setTimeout(timeoutMs, () => done(false));
    sock.once("connect", () => done(true));
    sock.once("error", () => done(false));
  });
}

/**
 * Where one station's Icecast-family config is written. Icecast 2, KH and RSAS
 * read XML, but each engine gets its own file: a station switched between them
 * (or a stale file from an earlier engine) can then never be started against a
 * config written for another binary.
 */
export function icecastConfigPath(stationId: string, engine: string): string {
  return path.join(stationDir(stationId), isIcecastFamily(engine) && engine !== "icecast" ? `${engine}.xml` : "icecast.xml");
}

/**
 * RSAS's web assets live beside the binary under the prefix install.sh uses.
 * Its status page is rendered from `<webroot>/../templates`, so the installer
 * puts `templates` next to `webroot`; RSAS_WEBROOT is the escape hatch for a
 * hand-installed build somewhere else.
 */
function rsasWebRoot(): string {
  return process.env.RSAS_WEBROOT || path.join(process.env.RSAS_HOME || "/opt/rsas", "webroot");
}

/**
 * RSAS speaks Icecast's source protocol and serves the same mounts, but its XML
 * is not Icecast's: logging is written under `<paths><logdir>`, TLS uses
 * `<tls>1</tls>` on the listen-socket plus separate certificate/private-key
 * paths, and Icecast-only nodes such as `<http-headers>`, `<security>` and
 * `<fileserve>` are deliberately absent. The Icecast status-page emulation is
 * what gives the panel `/status-json.xsl` for now-playing and listener counts.
 */
function rsasConfig(st: StationRow, sslPort?: number): string {
  const dir = stationDir(st.id);
  const certs = ensureTlsCerts();
  const tls = certs && sslPort ? certs : null;
  const sslSocket =
    tls && sslPort ? `<listen-socket><port>${sslPort}</port><tls>1</tls></listen-socket>` : "";
  const sslPaths = tls
    ? `<ssl-certificate>${tls.pem}</ssl-certificate>
        <ssl-private-key>${tls.pem}</ssl-private-key>`
    : "";
  return `<icecast>
    <location>LetsStreamIt</location>
    <admin>admin@localhost</admin>
    <limits>
        <!-- listen slots: the station's max-listener cap, +10 headroom so the
             panel's status polls still connect when the station is full -->
        <clients>${Math.min(Math.max(st.maxListeners, 1) + 10, 10010)}</clients>
    </limits>
    <hostname>localhost</hostname>
    <listen-socket><port>${st.port}</port></listen-socket>
    ${sslSocket}
    <paths>
        <logdir>${path.join(dir, "logs")}</logdir>
        <webroot>${rsasWebRoot()}</webroot>
        ${sslPaths}
    </paths>
    <!-- Icecast-compatible status pages, including /status-json.xsl. -->
    <emulation><icecast-status-page>1</icecast-status-page></emulation>
    <mount>
        <mount-name>${st.mount}</mount-name>
        <username>source</username>
        <password>${st.sourcePassword}</password>
        <max-listeners>${Math.max(st.maxListeners, 1)}</max-listeners>
    </mount>
</icecast>
`;
}

function icecastConfig(st: StationRow, sslPort?: number): string {
  // RSAS shares the family's mounts and status endpoints but not Icecast's
  // config vocabulary; its file is built above without the Icecast-only nodes.
  if (st.engine === "rsas") return rsasConfig(st, sslPort);
  const dir = stationDir(st.id);
  const owner = resolveIcecastOwner();
  const security = owner
    ? `<security><chroot>0</chroot><changeowner><user>${owner.user}</user><group>${owner.group}</group></changeowner></security>`
    : `<security><chroot>0</chroot></security>`;
  if (owner) chownRecursive(dir, owner.user, owner.group);
  // The panel owns the directory Icecast serves from, so `http://host:port/`
  // returns a real status page instead of the distro package's 404.
  const webroot = icecastWebRoot(BASE_DIR);
  const adminroot = icecastAdminRoot() ?? path.join(path.dirname(webroot), "admin");
  if (owner) chownRecursive(webroot, owner.user, owner.group);
  const kh = st.engine === "icecast-kh";
  const certs = ensureTlsCerts();
  // KH takes the certificate and no socket: it serves https on the station
  // port itself (see sslPortFor), so `kh` is enough to turn TLS on.
  const tls = certs && (kh || sslPort) ? certs : null;
  const sslSocket =
    !kh && tls && sslPort ? `<listen-socket><port>${sslPort}</port><ssl>1</ssl></listen-socket>` : "";
  // Icecast 2.4.4 expects the element name <ssl-certificate> and reads both
  // the certificate and private key from that one combined PEM file; KH reads
  // the same node (it also accepts `ssl_certificate`).
  const sslPaths = tls ? `<ssl-certificate>${tls.pem}</ssl-certificate>` : "";
  return `<icecast>
    <location>LetsStreamIt</location>
    <admin>admin@localhost</admin>
    <limits>
        <!-- listen slots: the station's max-listener cap, +10 headroom so the
             panel's status polls still connect when the station is full -->
        <clients>${Math.min(Math.max(st.maxListeners, 1) + 10, 10010)}</clients>
        <sources>10</sources>
        <queue-size>1048576</queue-size>
        <client-timeout>30</client-timeout>
        <header-timeout>15</header-timeout>
        <source-timeout>10</source-timeout>
        <burst-size>65535</burst-size>
    </limits>
    <authentication>
        <source-password>${st.sourcePassword}</source-password>
        <relay-user>relay</relay-user>
        <relay-password>${relayPassword(st)}</relay-password>
        <admin-user>admin</admin-user>
        <admin-password>${randomPassword(16)}</admin-password>
    </authentication>
    <hostname>localhost</hostname>
    <listen-socket><port>${st.port}</port></listen-socket>
    ${sslSocket}
    <http-headers><header name="Access-Control-Allow-Origin" value="*" /></http-headers>
    <fileserve>1</fileserve>
    <paths>
        <basedir>${path.dirname(webroot)}</basedir>
        <logdir>${path.join(dir, "logs")}</logdir>
        <webroot>${webroot}</webroot>
        <adminroot>${adminroot}</adminroot>
        <!-- Icecast serves a directory hit on "/" as a file and 404s it, so map
             the bare port to our status page the way the Debian package maps
             it to status.xsl. -->
        <alias source="/" destination="/index.html" />
        ${sslPaths}
    </paths>
    <logging>
        <!-- Icecast 2.4 renamed accessfile/errorfile to accesslog/errorlog and
             dropped logtype; both spellings parse on 2.4.4, but Icecast KH
             (karlheyes 2.4.0-kh22) warns about the old names as unknown nodes
             and then writes neither log, so the 2.4 names are the only ones
             that work on both binaries. -->
        <accesslog>access.log</accesslog>
        <errorlog>error.log</errorlog>
        <loglevel>3</loglevel>
        <logsize>100000</logsize>
    </logging>
    ${security}
</icecast>
`;
}

function shoutcastConfig(st: StationRow): string {
  const dir = stationDir(st.id);
  return [
    `password=${st.sourcePassword}`,
    `adminpassword=${randomPassword(16)}`,
    `portbase=${st.port}`,
    `publicserver=0`,
    `maxuser=${st.maxListeners}`,
    `logfile=${path.join(dir, "logs", "sc_serv.log")}`,
    `w3clog=${path.join(dir, "logs", "sc_w3c.log")}`,
    `banfile=${path.join(dir, "control", "sc_serv.ban")}`,
    `ripfile=${path.join(dir, "control", "sc_serv.rip")}`,
    ``,
  ].join("\n");
}

/**
 * Shoutcast DNAS 1.9.8 reads the classic Nullsoft ini (`MaxUser=`,
 * `PortBase=`) rather than DNAS v2's lowercase keys. `AdminPassword` is left
 * unset on purpose: with none configured the server accepts `admin:<Password>`
 * over HTTP Basic, so the panel's status polls can authenticate with the one
 * secret it already stores (the source password) and no second credential has
 * to be generated, written to disk and re-read per poll. A v1 server also
 * listens on portbase AND portbase+1, like DNAS v2.
 */
function shoutcast1Config(st: StationRow): string {
  const dir = stationDir(st.id);
  return [
    `MaxUser=${Math.max(1, Math.min(st.maxListeners, 10000))}`,
    `Password=${st.sourcePassword}`,
    // "/dev/null" disables the console log the old ini cannot turn another way;
    // the panel reads the stdout log it captures for the launcher instead.
    `LogFile=${path.join(dir, "logs", "sc_serv.log")}`,
    `RealTime=0`,
    `ScreenLog=0`,
    `ShowLastSongs=10`,
    `W3CEnable=No`,
    `W3CLog=${path.join(dir, "logs", "sc_w3c.log")}`,
    `BanFile=${path.join(dir, "control", "sc_serv.ban")}`,
    `RipFile=${path.join(dir, "control", "sc_serv.rip")}`,
    `SrcIP=ANY`,
    `DestIP=ANY`,
    `PublicServer=never`,
    `PortBase=${st.port}`,
    ``,
  ].join("\n");
}

/**
 * Station bitrate (kbps). HD sound pins it to 320 whatever the column says —
 * the flag is the operator's answer, and a stale `bitrate` from before they
 * turned HD on must not quietly downgrade the stream.
 */
export function stationBitrate(st: StationRow): number {
  if (st.hdAudio) return HD_BITRATE;
  const b = Math.floor(st.bitrate);
  return b >= 32 && b <= 320 ? b : 128;
}

/**
 * The MP3 encoder options an output publishes with — one function, so an HD
 * station cannot end up 48 kHz on its main mount and 44.1 kHz on its ladder.
 * Without HD the encoder keeps Liquidsoap's own defaults, exactly as before.
 */
function mp3Encoder(st: StationRow, bitrate: number): string {
  return st.hdAudio
    ? `%mp3(bitrate=${bitrate}, samplerate=${HD_SAMPLE_RATE}, stereo=true)`
    : `%mp3(bitrate=${bitrate})`;
}

/** Ladder renditions (kbps) from the csv column; empty when off. */
function stationLadder(st: StationRow): number[] {
  return (st.ladder || "")
    .split(",")
    .map((s) => Math.floor(Number(s.trim())))
    .filter((n) => Number.isFinite(n) && n >= 32 && n <= 320);
}

/**
 * The Liquidsoap code that keeps `nowplaying.txt` pointing at the file on air.
 *
 * The track-boundary callback fires when a new request starts, which is exactly
 * the moment the track changes — no polling, no log scraping, and no reliance on
 * whether the engine's own metadata survives the trip to Icecast. A live DJ on
 * the harbor has no file, and the callback then writes an empty string: that is
 * what clears the path, so the panel does not keep showing the AutoDJ's last
 * track while somebody else is on air.
 *
 * `file.write`'s path argument is unlabeled in Liquidsoap (verified against
 * 2.0.2), and `ignore(...)` covers both API shapes — the callback returns unit
 * on some 2.x builds and the source itself on others. *Which* registration
 * compiles is a question about the engine's release, not about this station, so
 * it is chosen by `trackerRegistration` from the version the panel already
 * reads.
 */
export function nowPlayingTracker(
  stationId: string,
  liquidsoapVersion: string = liquidsoapInfo().version
): string {
  const state = configSafe(nowPlayingStateFile(stationId), 300);
  return `def lsi_now(m) =
  f = m["filename"]
  file.write(data=f, "${state}")
end
${trackerRegistration(liquidsoapVersion, "lsi_now")}
`;
}

/**
 * The one line that registers a track-boundary handler with the engine's source.
 *
 * The engine refuses the whole script over the wrong spelling instead of warning
 * about it, so the panel writes the one its release rule picks rather than
 * guessing: the source-method call from 2.4 (`LIQUIDSOAP_SOURCE_METHOD_CALLBACKS`
 * above), the `source` namespace call before it. `version` is what
 * `liquidsoap --version` printed for the binary the panel runs; "" — a version
 * that could not be read — keeps the pre-2.4 spelling, which is what this panel
 * has always emitted and what every release the panel installs on its own uses.
 *
 * `synchronous=false` runs the handler off the streaming loop: it writes a file,
 * and what is on air must not wait for the disk. `handler` is the function to
 * call — the panel's own `lsi_now`, or a check harness's own logger.
 */
export function trackerRegistration(version: string, handler: string): string {
  const methodCallbacks =
    version !== "" && compareVersions(version, LIQUIDSOAP_SOURCE_METHOD_CALLBACKS) >= 0;
  return methodCallbacks
    ? `ignore(src.on_track(synchronous=false, ${handler}))`
    : `ignore(source.on_track(src, ${handler}))`;
}

/**
 * The AutoDJ script for `st`, ready to be written to `autodj.liq`.
 *
 * `liquidsoapVersion` is what `liquidsoap --version` printed for the binary this
 * script will be handed to, and it decides the release-specific spellings inside
 * (see `trackerRegistration`). Only the checks pass it explicitly, because they
 * need one release's script while another release is installed.
 */
export function liquidsoapScript(st: StationRow, liquidsoapVersion: string = liquidsoapInfo().version): string {
  const media = mediaDir(st.id);
  const bitrate = stationBitrate(st);
  const name = configSafe(st.name, 60) || "station";
  // Defence in depth: a mount written before validation existed, or edited
  // directly in the database, falls back instead of reaching the script.
  const mount = mountIssues(st.mount) ? "/stream" : st.mount;
  // The rotation engine (F9/F10/F15) writes rotation.m3u when the station has
  // scheduling features in play; plain random media rotation otherwise.
  const m3u = path.join(stationDir(st.id), "rotation.m3u");
  const hasRotation = fs.existsSync(m3u) && fs.readFileSync(m3u, "utf8").includes("/");
  // The rotation file is watched, not polled. A `reload=` playlist re-reads the
  // file every N seconds and — verified against Liquidsoap 2.0.2 — starts the
  // list over from its head when it does, so a track that is still playing when
  // a reload lands is picked again as soon as it ends. With the panel rewriting
  // the file whenever the track changes, that reload is what made a station
  // repeat: the head was re-loaded as "next" and the same song never left.
  // `reload_mode="watch"` instead re-reads only when the file actually changes,
  // keeps the cursor while it does not, and takes the new head at the next track
  // boundary — which is exactly the panel's contract (see refreshRotation in
  // src/lib/rotation.ts).
  const feed = hasRotation
    ? `playlist(mode="normal", reload_mode="watch", "${m3u}")`
    : `playlist(mode="randomize", reload=30, "${media}")`;
  // Go-live handover (F7): a DJ connecting to the harbor (BUTT/Mixxx on
  // port+1000, source password) takes over instantly; AutoDJ resumes when
  // they disconnect.
  const livePort = st.port + 1000;
  const backupFile = path.join(stationDir(st.id), "backup-url.txt");
  const backupUrl = fs.existsSync(backupFile) ? fs.readFileSync(backupFile, "utf8").trim() : "";
  // Two spellings the engine's release decides (see the constants above): how a
  // reference is read, and how `fallback` is told which child may be entered
  // mid-track. A version that could not be read ("") keeps the older spelling,
  // which is what every release the panel installs by itself accepted when this
  // script was written — and what the checks pass explicitly for each release.
  const versions = (at: string): boolean =>
    liquidsoapVersion !== "" && compareVersions(liquidsoapVersion, at) >= 0;
  const callRefs = versions(LIQUIDSOAP_REFERENCE_CALLS);
  const methodComposition = versions(LIQUIDSOAP_METHOD_COMPOSITION);
  const genericString = versions(LIQUIDSOAP_GENERIC_STRING);
  /** Read a `ref` — `q()` from 2.2, `!q` before it. Writing to it is `q := …` on both. */
  const deref = (name: string): string => (callRefs ? `${name}()` : `!${name}`);
  /** Render any value as text: `string_of` until 2.4, the generic `string` after. */
  const stringify = (expr: string): string =>
    genericString ? `string(${expr})` : `string_of(${expr})`;
  const children = `priority, rotation${backupUrl ? ", backup" : ""}`;
  // The AutoDJ picks a child only at a track boundary, and the live handover may
  // cut in at any moment — expressed as one call parameter below 2.5, and on the
  // sources themselves from 2.5 (see `LIQUIDSOAP_METHOD_COMPOSITION`).
  const autodjLine = methodComposition
    ? `autodj = fallback([${children}])`
    : `autodj = fallback(track_sensitive=true, [${children}])`;
  const srcLine = methodComposition
    ? `src = fallback([live.{track_sensitive = false}, autodj])`
    : `src = fallback(track_sensitive=false, [live, autodj])`;
  const common = `set("init.allow_root", true)
set("log.file", false)
set("log.stdout", true)
set("server.socket", true)
set("server.socket.path", "${configSafe(path.join(stationDir(st.id), "control.sock"), 300)}")
set("server.socket.permissions", 384)
live = input.harbor(id="live", "live", port=${livePort}, password="${st.sourcePassword}", buffer=2.0)
pending_tracks = ref(([] : [request]))
# What "no track to play" is written as, on purpose: neither null() nor a bare
# null. Liquidsoap turned the call form into a value in 2.4 ("null() replaced by
# null", 2.4.6 migration guide), and each spelling is a type error on the other
# family — the engine then refuses to start the AutoDJ at all, and a station
# with null() on 2.4 reports nothing but "Error 5:". A plain request is a valid
# request? on every version. This branch is unreachable anyway (available= above
# keeps the source from asking while the queue is empty), and an empty request
# that did slip through cannot be resolved, so it would be skipped rather than
# air something else.
def next_priority() =
  if list.is_empty(${deref("pending_tracks")}) then
    request.create("")
  else
    let [r, ...rest] = ${deref("pending_tracks")}
    pending_tracks := rest
    r
  end
end
priority = request.dynamic(id="panel", prefetch=0, available={not list.is_empty(${deref("pending_tracks")})}, next_priority)
server.register(namespace="panel", "push", fun (uri) -> begin
  r = request.create(uri)
  if request.resolve(content_type=priority, timeout=3.0, r) then
    pending_tracks := [...${deref("pending_tracks")}, r]
${stringify("request.id(r)")}
  else
    request.destroy(r)
    "Track could not be decoded."
  end
end)
server.register(namespace="panel", "queue", fun (_) -> string.concat(separator=" ", list.map(fun (r) -> ${stringify("request.id(r)")}, ${deref("pending_tracks")})))
rotation = ${feed}
${backupUrl ? `backup = input.http("${configSafe(backupUrl, 1000)}")\n` : ""}# The AutoDJ is the priority queue, then rotation — deliberately with no blank()
# child. A track_sensitive fallback only reconsiders at a track boundary, and
# blank() is one endless track: with it in the list, a source tree that starts a
# moment before the playlist has prepared its first file latches onto silence and
# never comes back — the station then streams nothing while the engine reports it
# on air and no metadata. mksafe(src) below is what makes the tree infallible,
# and it does switch back when a track arrives.
${autodjLine}
${srcLine}
server.register(namespace="panel", "advance", fun (_) -> begin priority.skip(); rotation.skip(); "Done." end)
server.register(namespace="panel", "recover", fun (_) -> begin live.stop(); priority.skip(); rotation.skip(); "Done." end)
server.register(namespace="panel", "order", fun (args) -> begin
  ids = string.split(separator=",", args)
  current = ${deref("pending_tracks")}
  valid = list.length(ids) == list.length(current) and list.for_all(fun (r) -> list.length(list.filter(fun (rid) -> rid == ${stringify("request.id(r)")}, ids)) == 1, current)
  if valid then
    ordered = list.map(fun (rid) -> list.hd(list.filter(fun (r) -> ${stringify("request.id(r)")} == rid, current)), ids)
    pending_tracks := ordered
    "Done."
  else "Queue changed; refresh and retry." end
end)
server.register(namespace="panel", "drop", fun (rid) -> begin
  removed = list.filter(fun (r) -> ${stringify("request.id(r)")} == rid, ${deref("pending_tracks")})
  pending_tracks := list.filter(fun (r) -> ${stringify("request.id(r)")} != rid, ${deref("pending_tracks")})
  list.iter(request.destroy, removed)
  "Done."
end)
`;
  // Playback polish (F12): crossfade between tracks + ReplayGain-ish dynamic
  // loudness normalisation. Both are optional and validated upstream.
  const xf = Math.min(Math.max(st.crossfade || 0, 0), 12);
  const polish =
    (xf > 0 ? `src = crossfade(duration=${xf}.0, fade_in=${Math.min(xf, 2)}.0, fade_out=${Math.min(xf, 2)}.0, src)\n` : "") +
    (st.normalize ? `src = normalize(src)\n` : "") +
    // Outputs require an infallible source, and crossfade's output is
    // fallible — mksafe guarantees silence rather than a dead output.
    `src = mksafe(src)\n`;
  // Bitrate ladder (F13): extra lower-bitrate renditions on derived mounts.
  const ladder = stationLadder(st).filter((b) => b !== bitrate);
  // Show recording (feature 3): one file per engine run, named for the moment
  // the engine started. The scheduler registers finished files as episodes.
  let recordingOut = "";
  if (st.recordShows) {
    const recDir = path.join(stationDir(st.id), "recordings");
    fs.mkdirSync(recDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[-:.]/g, "").slice(0, 15);
    const slug = st.name.replace(/[^\w-]+/g, "-").slice(0, 40) || "show";
    recordingOut = `output.file(${mp3Encoder(st, bitrate)}, "${path.join(recDir, `${stamp}-${slug}.mp3`)}", src)\n`;
  }
  // The engines publish these as icy-* headers, which is what makes both
  // public status pages show the station's real genre/site/description instead
  // of the engine defaults ("various", "Misc", www.shoutcast.com).
  // `description` is an icecast-only argument: `output.shoutcast` takes `genre`
  // and `url` and refuses the whole script over a `description` it does not have
  // (checked on 2.0.2 and 2.5.0), so the DNAS line asks for the two it has.
  const icyArgs = (...keys: string[]): string =>
    [
      [`genre`, st.genre],
      [`url`, st.socialWebsite ?? ""],
      [`description`, st.tagline],
    ]
      .filter(([key]) => keys.includes(key as string))
      .map(([key, value]) => [key, configSafe(value, 200)] as const)
      .filter(([, value]) => value !== "")
      .map(([key, value]) => `, ${key}="${value}"`)
      .join("");
  const icy = icyArgs("genre", "url", "description");
  const icyShoutcast = icyArgs("genre", "url");
  // The now-playing hand-off comes after `polish`, so it observes the same
  // source the outputs do, and before the outputs, which is the order a reader
  // expects: what is on air is settled first, then it is published.
  const tracker = nowPlayingTracker(st.id, liquidsoapVersion);
  // Both DNAS generations speak the Icecast-compatible source protocol, so one
  // Liquidsoap output serves them: only the server binary and its config differ.
  if (isShoutcast(st.engine)) {
    return (
      common +
      polish +
      tracker +
      recordingOut +
      `output.shoutcast(${mp3Encoder(st, bitrate)}, host="127.0.0.1", port=${st.port}, password="${st.sourcePassword}", name="${name}"${icyShoutcast}, src)\n`
    );
  }
  const outputs = [
    `output.icecast(${mp3Encoder(st, bitrate)}, host="127.0.0.1", port=${st.port}, password="${st.sourcePassword}", mount="${mount}", name="${name}"${icy}, src)`,
  ];
  for (const b of ladder) {
    outputs.push(
      `output.icecast(${mp3Encoder(st, b)}, host="127.0.0.1", port=${st.port}, password="${st.sourcePassword}", mount="${mount}_${b}", name="${name} ${b}k"${icy}, src)`
    );
  }
  return common + polish + tracker + recordingOut + outputs.join("\n") + "\n";
}

// ---------------------------------------------------------------------------
// Process control
// ---------------------------------------------------------------------------

function openLog(file: string): number {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return fs.openSync(file, "a");
}

function spawnDetached(
  bin: string,
  args: string[],
  cwd: string,
  logFile: string,
  cap: { key: string; kind: EngineKind }
): ChildProcess {
  const fd = openLog(logFile);
  let child: ChildProcess;
  try {
    child = spawnCapped(
      bin,
      args,
      {
        cwd,
        detached: true,
        stdio: ["ignore", fd, fd],
        env: process.env,
      },
      {
        ...cap,
        // A host without cgroup delegation runs the engine uncapped; the engine's
        // own log is where the operator already looks when something is odd.
        onNote: (note) => {
          try {
            fs.appendFileSync(logFile, `${note}\n`);
          } catch {
            /* best effort; a missing note must never fail a start */
          }
        },
      }
    );
  } finally {
    // The child owns its duplicate of the descriptor; the parent's copy is not
    // needed and would leak once per engine start.
    fs.closeSync(fd);
  }
  // `spawn` reports a missing loader or a vanished binary asynchronously. An
  // unhandled 'error' event would take the whole panel down from inside a
  // request, so it is logged where `startEngine` reads it and nothing escapes.
  child.once("error", (err) => {
    try {
      fs.appendFileSync(logFile, `[panel] failed to start ${bin}: ${err.message}\n`);
    } catch {
      /* the engine's log is best-effort; this handler must never throw */
    }
  });
  child.unref();
  return child;
}

/** Quote one argument for the `/bin/sh` supervisor that restarts ffmpeg. */
function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * Start the ffmpeg process (under a tiny supervisor) that turns the station's
 * private Icecast mount into Apple HLS: MPEG-TS segments carrying AAC-LC, a
 * six-segment sliding window and no `#EXT-X-ENDLIST`, because this is live.
 *
 * The supervisor is deliberate. ffmpeg exits when the origin has no source
 * yet — the normal state between "station started" and "DJ connected" — and a
 * bare child would leave the station claiming to be on air with no manifest
 * until the next reconcile. The loop retries once a second without touching the
 * Icecast origin, so connecting a DJ makes HLS appear without restarting the
 * stream (and without dropping the source).
 */
function startHlsPackager(st: StationRow): StartResult {
  if (engineTrouble(BIN.ffmpeg) !== null) {
    return {
      ok: false,
      error: `HLS needs ffmpeg to package its segments, but ${BIN.ffmpeg} cannot run on this server.`,
    };
  }
  if (engineTrouble(BIN.icecast) !== null) {
    return {
      ok: false,
      error: `HLS uses Icecast as its origin, but ${BIN.icecast} cannot run on this server.`,
    };
  }

  const dir = stationDir(st.id);
  const out = hlsAudioDir(st.id);
  // A new run must never inherit a playlist whose segments the previous run has
  // already deleted. The supervisor is stopped first so it cannot recreate a
  // file underneath this cleanup.
  killPidFile(st.id, "hls");
  try {
    for (const name of fs.readdirSync(out)) {
      fs.rmSync(path.join(out, name), { recursive: true, force: true });
    }
  } catch {
    /* best effort — ffmpeg overwrites the manifest and its segments */
  }

  const mount = mountIssues(st.mount) ? "/stream" : st.mount;
  const bitrate = stationBitrate(st);
  const renditions = hlsLadderFor(bitrate, stationLadder(st));
  const sampleRate = st.hdAudio ? HD_SAMPLE_RATE : 44100;
  // One directory per rendition plus the multivariant playlist at the top. The
  // master is written before ffmpeg starts, so a player that connects while the
  // first segment is still being cut gets a playlist that names where to look
  // rather than a 404.
  for (const rendition of renditions) {
    fs.mkdirSync(path.join(out, String(rendition)), { recursive: true });
  }
  fs.writeFileSync(path.join(out, HLS_AUDIO_ENTRY), hlsMasterPlaylist(renditions));
  const args = [
    "-hide_banner",
    "-loglevel",
    "warning",
    "-nostdin",
    "-y",
    // Reconnect before the supervisor has to: a dropped source should resume
    // into the same segmenter rather than start a new one every time.
    "-reconnect",
    "1",
    "-reconnect_streamed",
    "1",
    "-reconnect_at_eof",
    "1",
    "-reconnect_delay_max",
    "5",
    "-rw_timeout",
    "10000000",
    "-i",
    `http://127.0.0.1:${st.port}${mount}`,
    "-vn",
    // One encode and one segmenter per rendition: the inputs are identical, so
    // ffmpeg reads the source once and each output cuts its own playlist.
    ...renditions.flatMap((rendition) => [
      "-map",
      "0:a:0",
      "-c:a",
      "aac",
      "-b:a",
      `${rendition}k`,
      "-ar",
      String(sampleRate),
      "-ac",
      "2",
      "-f",
      "hls",
      "-hls_time",
      "6",
      "-hls_list_size",
      "6",
      "-hls_flags",
      "delete_segments+omit_endlist",
      "-hls_segment_filename",
      path.join(out, String(rendition), "segment_%05d.ts"),
      path.join(out, String(rendition), HLS_AUDIO_ENTRY),
    ]),
  ];
  const command = `while :; do ${shellQuote(BIN.ffmpeg)} ${args
    .map(shellQuote)
    .join(" ")}; sleep 1; done`;
  const child = spawnDetached("/bin/sh", ["-c", command], dir, path.join(dir, "logs", "hls.log"), {
    key: st.id,
    kind: "hls",
  });
  rt(st.id).hls = child;
  writePidFile(st.id, "hls", child.pid);
  return { ok: true };
}

function pidFile(stationId: string, kind: "server" | "autodj" | "hls"): string {
  return path.join(stationDir(stationId), `${kind}.pid`);
}

function alive(pid: number | undefined): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  // A process that has exited but has not been reaped yet still accepts signal
  // 0, so an AutoDJ that died a moment ago would read as running (measured: an
  // immediately-failing Liquidsoap answers signal 0 for the first second or so).
  // /proc names that state; without procfs the signal-0 answer stands.
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    const end = stat.lastIndexOf(")");
    return end === -1 ? true : stat.slice(end + 2, end + 3) !== "Z";
  } catch {
    return true;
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

function killPidFile(stationId: string, kind: "server" | "autodj" | "hls"): void {
  const pid = readPid(pidFile(stationId, kind));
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
    fs.rmSync(pidFile(stationId, kind), { force: true });
  } catch {
    /* ignore */
  }
}

function writePidFile(stationId: string, kind: "server" | "autodj" | "hls", pid: number | undefined): void {
  // A child that never started has no pid; writing "undefined" would make a
  // later status check try to signal it.
  if (!pid) return;
  fs.writeFileSync(pidFile(stationId, kind), String(pid));
}

export type StationStatus = {
  engineRunning: boolean;
  autodjRunning: boolean;
  /** The HLS packager is alive; false (and unused) for every other engine. */
  hlsRunning: boolean;
  serverPid?: number;
  autodjPid?: number;
  listening: boolean;
};

async function isListening(port: number): Promise<boolean> {
  return !(await portFree(port));
}

export async function stationStatus(st: StationRow): Promise<StationStatus> {
  // A live-video station has no process of its own: it is served by one shared
  // ingest per engine (MediaMTX, SRS, Red5 Free, Red5 Pro or NGINX RTMP), so "running" is that ingest being up.
  // SRS, Red5 and nginx additionally check the station's key on publish. Reporting the
  // per-station pid files here would say every video station is down.
  if (st.kind === "video" || isVideoEngine(st.engine)) {
    const { ingestRunning } = await import("./video");
    const up = ingestRunning(st.engine);
    return { engineRunning: up, autodjRunning: false, hlsRunning: false, listening: up };
  }

  const entry = rt(st.id);
  const serverPid = alive(entry.server?.pid) ? entry.server!.pid : readPid(pidFile(st.id, "server"));
  const autodjPid = alive(entry.autodj?.pid)
    ? entry.autodj!.pid
    : readPid(pidFile(st.id, "autodj"));
  const hlsPid = alive(entry.hls?.pid) ? entry.hls!.pid : readPid(pidFile(st.id, "hls"));
  return {
    engineRunning: !!serverPid && alive(serverPid),
    autodjRunning: !!autodjPid && alive(autodjPid),
    hlsRunning: !!hlsPid && alive(hlsPid),
    serverPid: serverPid && alive(serverPid) ? serverPid : undefined,
    autodjPid: autodjPid && alive(autodjPid) ? autodjPid : undefined,
    listening: await isListening(st.port),
  };
}

export type StartResult = { ok: true } | { ok: false; error: string };

export async function startEngine(st: StationRow): Promise<StartResult> {
  // Video first: starting a live-video station means making sure the shared
  // ingest server is up with this station's publish path in its config. Falling
  // through to the audio engines would open an Icecast (or DNAS) server on a
  // port nothing ever publishes to, and call it on air.
  if (st.kind === "video" || isVideoEngine(st.engine)) {
    const { ensureIngest } = await import("./video");
    // Red5 Pro is a Pro feature. This is the start path the scheduler and the
    // boot reconcile use; the station APIs are already behind the panel gate.
    // The publish hook refuses new streams, so a station already on air is not
    // cut off, but a stopped Red5 Pro station does not start without Pro.
    const ingest =
      st.engine === "red5" && !(await panelLicensePro())
        ? {
            ok: false as const,
            error:
              "Red5 Pro is a Pro feature. Enter a Pro licence key on the Licence page, then start the station again.",
          }
        : await ensureIngest(st.engine);
    if (!ingest.ok) {
      await db()
        .update(stations)
        .set({ status: "error", lastError: ingest.error })
        .where(eq(stations.id, st.id))
        .catch(() => undefined);
      return { ok: false, error: ingest.error };
    }
    await db().update(stations).set({ status: "running", lastError: null }).where(eq(stations.id, st.id));
    return { ok: true };
  }

  // HLS has no binary of its own: it runs a private Icecast origin and the
  // ffmpeg packager below. Probing `hls` directly would find no path at all and
  // report an installed engine as missing.
  const engineBin = isHlsEngine(st.engine) ? BIN.icecast : BIN[st.engine];
  if (isHlsEngine(st.engine)) {
    const packager = probeEngine(BIN.ffmpeg);
    if (packager.trouble) {
      return {
        ok: false,
        error:
          `HLS needs ffmpeg to package its segments, but ${BIN.ffmpeg} is not usable on this server. ` +
          `Install ffmpeg (install.sh does) or point FFMPEG_BIN at a working build.`,
      };
    }
    // A previous packager must not keep writing into the directory this run is
    // about to clear.
    killPidFile(st.id, "hls");
  }
  const probe = probeEngine(engineBin);
  if (probe.trouble) {
    // The two engines with a non-obvious fix get their own sentence. The
    // distribution engines name the path that was probed, and a file that is
    // present without its executable bit (a copy or an archive extraction
    // drops it), or whose 32-bit loader is absent, is not an uninstalled one:
    // the fixes are a chmod or a 32-bit runtime, not the installer's download.
    if (st.engine === "icecast-kh") {
      return { ok: false, error: icecastKhMissingSentence(engineBin) };
    }
    if (st.engine === "shoutcast1") {
      return { ok: false, error: shoutcast1TroubleSentence(engineBin) };
    }
    if (probe.trouble === "not-executable") {
      return {
        ok: false,
        error:
          `${engineLabel(st.engine)} is installed at ${engineBin} but cannot be run: the file is there ` +
          `without its executable bit. Fix it with \`chmod +x ${engineBin}\` — nothing needs reinstalling.`,
      };
    }
    if (probe.trouble === "missing-loader") {
      // A 32-bit build on a host with no 32-bit glibc: the file and its
      // executable bit are fine, and the kernel stops at the interpreter.
      const loader = probe.interpreter || "/lib/ld-linux.so.2";
      const override = st.engine === "shoutcast" ? "SHOUTCAST_BIN" : "ICECAST_BIN";
      return {
        ok: false,
        error:
          `${engineLabel(st.engine)} is installed at ${engineBin} but cannot run: its 32-bit loader ${loader} is missing. ` +
          `Install 32-bit glibc — libc6-i386 on Debian/Ubuntu, glibc.i686 on RHEL/Fedora, glibc-32bit on openSUSE — ` +
          `then restart the panel, or point ${override} at a build that runs.`,
      };
    }
    return { ok: false, error: `${engineLabel(st.engine)} binary not installed on this server.` };
  }

  const dir = stationDir(st.id);
  mediaDir(st.id);

  if (isIcecast(st.engine)) {
    // Icecast 2 and RSAS get their own HTTPS socket when certs are available
    // and the derived TLS port is free; otherwise they run plain HTTP only.
    // Icecast KH needs no socket to reserve — it serves https on the station
    // port itself once the config names a certificate (see sslPortFor).
    let sslPort: number | undefined;
    const candidate = sslPortFor(st);
    if (
      !isHlsEngine(st.engine) &&
      st.engine !== "icecast-kh" &&
      ensureTlsCerts() &&
      candidate <= 65535 &&
      (await portFree(candidate))
    ) {
      sslPort = candidate;
    }
    const cfg = icecastConfigPath(st.id, st.engine);
    writePrivateSync(cfg, icecastConfig(st, sslPort));
    const child = spawnDetached(engineBin, ["-c", cfg], dir, path.join(dir, "logs", "stdout.log"), {
      key: st.id,
      kind: "icecast",
    });
    rt(st.id).server = child;
    writePidFile(st.id, "server", child.pid);
  } else if (st.engine === "shoutcast1") {
    const cfg = path.join(dir, "sc_serv.ini");
    fs.mkdirSync(path.join(dir, "control"), { recursive: true });
    writePrivateSync(cfg, shoutcast1Config(st));
    // v1 resolves relative log paths against the binary's directory, so it runs
    // with the station dir as cwd and every path in the ini is absolute.
    const child = spawnDetached(BIN.shoutcast1, [cfg], dir, path.join(dir, "logs", "stdout.log"), {
      key: st.id,
      kind: "icecast",
    });
    rt(st.id).server = child;
    writePidFile(st.id, "server", child.pid);
  } else {
    const cfg = path.join(dir, "sc_serv.conf");
    fs.mkdirSync(path.join(dir, "control"), { recursive: true });
    writePrivateSync(cfg, shoutcastConfig(st));
    const child = spawnDetached(BIN.shoutcast, [cfg], dir, path.join(dir, "logs", "stdout.log"), {
      key: st.id,
      kind: "icecast",
    });
    rt(st.id).server = child;
    writePidFile(st.id, "server", child.pid);
  }

  // wait for the port to come up (max ~6s)
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 200));
    if (await isListening(st.port)) {
      // HLS starts after the origin, never before it: ffmpeg's first request
      // would 502 and its supervisor would spend a second retrying for no
      // reason. The manifest itself appears only once a source publishes, which
      // is the normal offline-to-live transition.
      if (isHlsEngine(st.engine)) {
        const packager = startHlsPackager(st);
        if (!packager.ok) {
          await db()
            .update(stations)
            .set({ status: "error", lastError: packager.error })
            .where(eq(stations.id, st.id));
          killPidFile(st.id, "server");
          return { ok: false, error: packager.error };
        }
      }
      await db().update(stations).set({ status: "running", lastError: null }).where(eq(stations.id, st.id));
      return { ok: true };
    }
    const entry = rt(st.id);
    if (entry.server && !alive(entry.server.pid)) break; // crashed early
  }

  const logTail = tailLog(path.join(dir, "logs", "stdout.log")) ||
    tailLog(path.join(dir, "logs", "error.log")) ||
    "engine failed to open its port";
  await db().update(stations).set({ status: "error", lastError: logTail }).where(eq(stations.id, st.id));
  killPidFile(st.id, "server");
  return { ok: false, error: logTail };
}

export async function stopEngine(stationId: string): Promise<void> {
  killPidFile(stationId, "server");
  killPidFile(stationId, "autodj");
  killPidFile(stationId, "hls");
  const entry = registry().get(stationId);
  if (entry) {
    entry.server = undefined;
    entry.autodj = undefined;
    entry.hls = undefined;
    entry.restarts = 0;
  }
  // A stopped HLS station must not leave a manifest behind that a player could
  // fetch as if it were still live. Other engines have no such directory, so
  // removing it is harmless for them.
  try {
    fs.rmSync(path.join(stationDir(stationId), "hls"), { recursive: true, force: true });
  } catch {
    /* best effort */
  }
  try {
    await db().update(stations).set({ status: "stopped", lastError: null }).where(eq(stations.id, stationId));
  } catch {
    /* db down */
  }
}

export async function startAutodj(st: StationRow): Promise<StartResult> {
  if (engineTrouble(BIN.liquidsoap) !== null)
    return { ok: false, error: "Liquidsoap is not installed on this server." };
  const dir = stationDir(st.id);
  // Each run starts with no track: the state file only ever describes the
  // AutoDJ that is running now, never one that has already stopped.
  try {
    fs.rmSync(nowPlayingStateFile(st.id), { force: true });
  } catch {
    /* best effort */
  }
  const script = path.join(dir, "autodj.liq");
  writePrivateSync(script, liquidsoapScript(st));
  const logFile = path.join(dir, "logs", "autodj.log");
  // Where this run's log begins, so a failure is reported with its own reason.
  let logFrom = 0;
  try {
    logFrom = fs.statSync(logFile).size;
  } catch {
    /* first run: the file is created by the spawn below */
  }
  const child = spawnDetached(BIN.liquidsoap, [script], dir, logFile, {
    key: st.id,
    kind: "liquidsoap",
  });
  rt(st.id).autodj = child;
  writePidFile(st.id, "autodj", child.pid);

  // Wait until the AutoDJ is *proved* up before saying so.
  //
  // This used to sleep 800 ms and check `alive(child.pid)`, which cannot work:
  // a process that died on startup is a zombie for the first second or so, still
  // answering signal 0 (measured against Liquidsoap with its harbour port taken).
  // The panel therefore reported "AutoDJ started" for a process that had already
  // exited, left the station on air and silent, and recorded no reason anywhere —
  // which is what a player then shows as "nothing reported by the engine".
  //
  // So watch the child itself: its exit state once Node has reaped it, and its
  // process state until then (a zombie is not a running AutoDJ). Two seconds is
  // the window a startup failure needs to become visible — the alternative, a
  // "is the DJ harbour port listening?" probe, is wrong: some other process may
  // hold that port, which is precisely the failure being tested for.
  const deadline = Date.now() + 2000;
  let failure: string | null = null;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 250));
    if (child.exitCode !== null || child.signalCode !== null || !alive(child.pid)) {
      failure =
        failureSince(logFile, logFrom) ?? "Liquidsoap exited without saying why.";
      break;
    }
  }
  if (failure) {
    killPidFile(st.id, "autodj");
    rt(st.id).autodj = undefined;
    // Record it, so the dashboard and the health page can say why the station is
    // silent instead of leaving an operator to guess.
    await db()
      .update(stations)
      .set({ lastError: `AutoDJ failed to start: ${failure}` })
      .where(eq(stations.id, st.id))
      .catch(() => undefined);
    return { ok: false, error: `The AutoDJ could not start. ${failure}` };
  }
  await db()
    .update(stations)
    .set({ lastError: null })
    .where(eq(stations.id, st.id))
    .catch(() => undefined);
  return { ok: true };
}

export async function stopAutodj(stationId: string): Promise<void> {
  killPidFile(stationId, "autodj");
  const entry = registry().get(stationId);
  if (entry) entry.autodj = undefined;
}

/**
 * Restart the engine of every station that is on air.
 *
 * Icecast loads its TLS certificate when it starts, so one renewed on disk is
 * not used by a station that is already running. This is what the Admin → SSL
 * "restart stations" affords: a restart re-reads `current.pem` and the generated
 * config. It costs listeners a few seconds, so it is only ever called from an
 * explicit admin action.
 *
 * Nothing throws: one station that refuses to come back must not stop the others
 * being restarted, and the caller reports what failed by name.
 */
export async function restartRunningEngines(): Promise<{ restarted: number; failed: string[] }> {
  const rows = await db().select().from(stations).where(eq(stations.status, "running"));
  const failed: string[] = [];
  let restarted = 0;
  for (const st of rows) {
    try {
      // Stops the engine and the AutoDJ together; both are started again below.
      await stopEngine(st.id);
      const engine = await startEngine(st);
      if (!engine.ok) {
        failed.push(`${st.name}: ${engine.error}`);
        continue;
      }
      if (st.autodjEnabled) await startAutodj(st);
      restarted += 1;
    } catch (err) {
      failed.push(`${st.name}: ${(err as Error).message}`);
    }
  }
  return { restarted, failed };
}

export function tailLog(file: string, lines = 8): string | null {
  try {
    const content = fs.readFileSync(file, "utf8");
    const parts = content.split("\n").filter(Boolean);
    return parts.slice(-lines).join("\n") || null;
  } catch {
    return null;
  }
}

/** Liquidsoap's greeting, not a reason — see `engineFailureReport`. */
const ENGINE_NOISE =
  /dynamic module|find binary bwrap|deprecated|warning|sandbox|using preferred|using samplerate/i;
/** A sentence that names a failure, wherever the engine printed it. */
const ENGINE_FAILURE =
  /error|address already in use|fatal|exception|permission denied|no such file|cannot|failed/i;
/** One of the engine's own timestamped log entries (`2026/10/14 17:19:49 [x:2] …`). */
const ENGINE_LOG_ENTRY = /^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}/;
/** The first line of a language diagnostic: `Error 5: this value has type`. */
const ENGINE_DIAGNOSTIC = /^(?:\[[^\]]*\]\s*)?Error \d+:/;

/** How much of a diagnosis an operator is shown (both UIs are one line wide). */
const FAILURE_MAX_CHARS = 600;

/**
 * Why an engine died, in its own words — the whole diagnosis, flattened to one
 * line.
 *
 * Liquidsoap's language diagnostics are *blocks*, not lines, and a type error is
 * the one the AutoDJ actually dies of: the engine compiles the script this panel
 * generated, so a construct the installed release does not accept is a fatal
 * type error before any audio is touched. It reads:
 *
 *     At autodj.liq, line 12, char 30-42:
 *     p = request.dynamic(id="panel", … next_priority)
 *
 *     Error 5: this value has type
 *       (...) -> request?
 *     but it should be a subtype of
 *       request?
 *
 * Reporting only the line that matched — which is what this used to do — threw
 * away the location, the offending source line and both types, and left an
 * operator with "AutoDJ failed to start: Error 5:" and nothing to act on. So the
 * block is collected whole: the lines above it (the location, the source) and the
 * lines below it (the detail), skipping the startup chatter every run prints and
 * never folding in a later timestamped log entry, which is a different failure
 * whose own line already says what happened. A log with nothing alarming in it
 * — a process that exited silently — reports its first line, as before.
 */
export function engineFailureReport(text: string): string | null {
  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "" && !ENGINE_NOISE.test(l));
  const at = lines.findIndex((l) => ENGINE_FAILURE.test(l));
  if (at === -1) return (lines[0] ?? null)?.slice(0, FAILURE_MAX_CHARS) ?? null;

  const parts = [lines[at]];
  if (ENGINE_DIAGNOSTIC.test(lines[at])) {
    // Forwards first (the detail), then back (the location and the source line),
    // so the cap below can never drop the part that names the type.
    for (let i = at + 1; i < lines.length && parts.length < 5; i += 1) {
      if (ENGINE_LOG_ENTRY.test(lines[i])) break;
      parts.push(lines[i]);
    }
    for (let i = at - 1; i >= 0 && i >= at - 2; i -= 1) {
      if (ENGINE_LOG_ENTRY.test(lines[i])) break;
      parts.unshift(lines[i]);
    }
  }
  return parts.join(" ").replace(/\s+/g, " ").trim().slice(0, FAILURE_MAX_CHARS) || null;
}

/**
 * The same report, read from what a process appended to its log since `from`.
 *
 * The last lines of a dead Liquidsoap are its shutdown sequence, which explains
 * nothing; the sentence worth showing an operator ("Address already in use in
 * bind()!") is a few lines earlier. Only the bytes written by this run are read,
 * so a long-lived log cannot make the message quote an older failure.
 */
function failureSince(file: string, from: number): string | null {
  try {
    const stat = fs.statSync(file);
    const start = stat.size > from ? from : 0;
    const length = stat.size - start;
    if (length <= 0) return null;
    const fd = fs.openSync(file, "r");
    const buf = Buffer.alloc(length);
    try {
      fs.readSync(fd, buf, 0, length, start);
    } finally {
      fs.closeSync(fd);
    }
    return engineFailureReport(buf.toString("utf8"));
  } catch {
    return null;
  }
}

/**
 * Reconcile DB state with real processes. Called at boot and by the scheduler:
 * - station marked running but engine dead → restart with backoff
 * - autodj_enabled but AutoDJ dead → restart AutoDJ
 * - engine alive but DB out of sync → fix DB
 */
export async function reconcile(): Promise<void> {
  const rows = await db().select().from(stations);
  const now = Date.now();
  for (const st of rows) {
    try {
      const status = await stationStatus(st);
      const wantsRunning = st.status === "running";

      if (wantsRunning && !status.engineRunning) {
        const entry = rt(st.id);
        if (now - entry.lastRestartAt < 15_000) continue; // backoff window
        entry.restarts += 1;
        entry.lastRestartAt = now;
        if (entry.restarts > 5) {
          await db()
            .update(stations)
            .set({ status: "error", lastError: "Engine crashed repeatedly; giving up until manually restarted." })
            .where(eq(stations.id, st.id));
          continue;
        }
        const res = await startEngine(st);
        if (res.ok && st.autodjEnabled) await startAutodj(st);
        continue;
      }

      if (wantsRunning && st.autodjEnabled && !status.autodjRunning) {
        await startAutodj(st);
      }

      // The HLS packager is independent of the origin: restart only it when its
      // supervisor disappears, never the Icecast server that may have a live
      // source connected.
      if (wantsRunning && isHlsEngine(st.engine) && !status.hlsRunning) {
        startHlsPackager(st);
      }

      if (!wantsRunning && status.engineRunning) {
        // DB says stopped but process lives (e.g. after DB edit) — trust DB
        await stopEngine(st.id);
      }

      if (wantsRunning && st.status !== "running" && status.engineRunning) {
        await db().update(stations).set({ status: "running", lastError: null }).where(eq(stations.id, st.id));
      }
    } catch (err) {
      console.error(`[reconcile] station ${st.id}:`, (err as Error).message);
    }
  }
}

export async function deleteStationRuntime(stationId: string): Promise<void> {
  await stopEngine(stationId);
  try {
    fs.rmSync(path.join(RUNTIME_ROOT, stationId), { recursive: true, force: true });
    fs.rmSync(path.join(MEDIA_ROOT, stationId), { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}

export async function getRunningStationIds(ids: string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const rows = await db().select({ id: stations.id }).from(stations).where(inArray(stations.id, ids));
  return rows.map((r) => r.id);
}
