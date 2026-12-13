/**
 * Browser go-live — a DJ publishing from the Studio page, no desktop encoder.
 *
 * The Studio already had a microphone level meter and a handover checklist, but
 * nothing that sent audio anywhere: a phone DJ had to install butt or OBS and
 * type the harbour credentials by hand. This closes that gap without adding a
 * WebSocket server or a new daemon.
 *
 * The browser records Opus in WebM (`MediaRecorder`, one second per chunk) and
 * POSTs the chunks to the panel. The panel holds one ffmpeg per session and pipes
 * the chunks into it; ffmpeg transcodes to MP3 and publishes to the station's own
 * mount over Icecast's source protocol. The station's source password never
 * leaves the server — the browser only ever holds an opaque session id.
 *
 * Deliberate limits, because a one-way audio ingest is easy to get wrong:
 *
 *   - Icecast only. Shoutcast's source handshake is a different protocol and is
 *     not worth faking; the API says so instead of failing at the last byte.
 *   - One session per station: a second DJ pressing go-live takes the mount,
 *     which is what "live" means — the previous session is told it was replaced.
 *   - Chunks and sessions are bounded, and the session dies on its own after six
 *     hours so a forgotten tab cannot hold the mount all night.
 */
import { type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnCapped } from "./engine-limits";
import { isIcecastFamily } from "./engines";
import { stationDir } from "./streams";
import type { StationRow } from "./types";

const FFMPEG = process.env.FFMPEG_BIN || "/usr/bin/ffmpeg";
const MAX_SESSION_MS = 6 * 60 * 60_000;
export const MAX_SOURCE_CHUNK = 512 * 1024;

type Session = {
  id: string;
  stationId: string;
  userId: string;
  child: ChildProcess;
  logFd: number;
  startedAt: number;
  bytes: number;
  timer: ReturnType<typeof setTimeout>;
};

const sessions = new Map<string, Session>();

export function browserSourceAvailable(): boolean {
  try {
    return fs.existsSync(/* turbopackIgnore: true */ FFMPEG);
  } catch {
    return false;
  }
}

function mountOf(st: StationRow): string {
  return st.mount.startsWith("/") ? st.mount : `/${st.mount}`;
}

function icecastUrl(st: StationRow): string {
  // Icecast's source URL form: icecast://user:pass@host:port/mount. The password
  // is URL-encoded because a source password may contain characters that would
  // otherwise be parsed as part of the authority.
  return `icecast://source:${encodeURIComponent(st.sourcePassword)}@127.0.0.1:${st.port}${mountOf(st)}`;
}

export type StartResult = { ok: true; sessionId: string } | { ok: false; error: string };

/** Start an ingest session for one DJ. Any previous session on the station is stopped. */
export function startBrowserSource(st: StationRow, userId: string): StartResult {
  if (!isIcecastFamily(st.engine)) {
    return {
      ok: false,
      error: "Browser go-live publishes over Icecast's source protocol. Use an encoder for Shoutcast stations.",
    };
  }
  if (!browserSourceAvailable()) {
    return { ok: false, error: `ffmpeg is not installed on this server (expected at ${FFMPEG}).` };
  }
  if (st.status !== "running") {
    return { ok: false, error: "Start the station first — the source needs the engine listening." };
  }
  for (const session of sessions.values()) {
    if (session.stationId === st.id) stopBrowserSource(session.id);
  }

  const id = crypto.randomUUID();
  const logDir = path.join(stationDir(st.id), "logs");
  fs.mkdirSync(logDir, { recursive: true });
  const logFd = fs.openSync(path.join(logDir, "browser-source.log"), "a");
  const bitrate = Math.max(32, Math.min(320, st.bitrate || 128));

  const child = spawnCapped(
    FFMPEG,
    [
      "-hide_banner",
      "-loglevel",
      "warning",
      "-i",
      "pipe:0",
      "-c:a",
      "libmp3lame",
      "-b:a",
      `${bitrate}k`,
      "-ar",
      "44100",
      "-ac",
      "2",
      "-f",
      "mp3",
      icecastUrl(st),
    ],
    { stdio: ["pipe", logFd, logFd] },
    // A browser session's ffmpeg is a station's encoder: capped under the
    // station, and noted in the session log when the host cannot cap it.
    {
      key: st.id,
      kind: "browser",
      onNote: (note) => {
        try {
          fs.appendFileSync(path.join(logDir, "browser-source.log"), `${note}\n`);
        } catch {
          /* best effort */
        }
      },
    }
  );

  const session: Session = {
    id,
    stationId: st.id,
    userId,
    child,
    logFd,
    startedAt: Date.now(),
    bytes: 0,
    // A forgotten tab must not hold the mount forever.
    timer: setTimeout(() => stopBrowserSource(id), MAX_SESSION_MS),
  };
  sessions.set(id, session);

  child.on("error", () => stopBrowserSource(id));
  child.on("close", () => stopBrowserSource(id));

  return { ok: true, sessionId: id };
}

/** Write one recorded chunk. Returns an error only when the session is gone. */
export function pushSourceChunk(sessionId: string, userId: string, chunk: Buffer): { ok: boolean; error?: string } {
  const session = sessions.get(sessionId);
  if (!session) return { ok: false, error: "This go-live session has ended. Press go-live again." };
  if (session.userId !== userId) return { ok: false, error: "This go-live session belongs to another DJ." };
  if (chunk.length === 0) return { ok: true };
  if (chunk.length > MAX_SOURCE_CHUNK) return { ok: false, error: "Chunk too large." };
  const stdin = session.child.stdin;
  if (!stdin || stdin.destroyed) return { ok: false, error: "The encoder has stopped." };
  session.bytes += chunk.length;
  stdin.write(chunk);
  return { ok: true };
}

/** End a session. Idempotent — the close handler calls it too. */
export function stopBrowserSource(sessionId: string): void {
  const session = sessions.get(sessionId);
  if (!session) return;
  sessions.delete(sessionId);
  clearTimeout(session.timer);
  try {
    session.child.stdin?.end();
  } catch {
    /* already closed */
  }
  // Give ffmpeg a moment to flush the last frames, then make sure it is gone.
  const child = session.child;
  const kill = setTimeout(() => child.kill("SIGKILL"), 2000);
  child.once("close", () => clearTimeout(kill));
  try {
    fs.closeSync(session.logFd);
  } catch {
    /* the child may have closed it already */
  }
}

/** What the Studio shows: is this station being fed from a browser right now? */
export function browserSourceStatus(stationId: string): { live: boolean; startedAt: string | null; bytes: number } {
  for (const session of sessions.values()) {
    if (session.stationId === stationId) {
      return { live: true, startedAt: new Date(session.startedAt).toISOString(), bytes: session.bytes };
    }
  }
  return { live: false, startedAt: null, bytes: 0 };
}
