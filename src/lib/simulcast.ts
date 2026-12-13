/**
 * Simulcast — one station carries another station's live show.
 *
 * The panel already had relays for a *different* job: another panel pulling this
 * station's stream (`station_relays`, the Relay manager). This is the inside-the-
 * box version, for the network tab the dashboard implies: station A goes live,
 * stations B and C carry the same audio with their own mounts, tune-in links and
 * sponsor spots around it.
 *
 * The implementation is deliberately the smallest one that is real: ffmpeg pulls
 * A's local mount and publishes it to B's mount over Icecast's source protocol,
 * exactly as an encoder would. B's own AutoDJ must be stopped first — two sources
 * on one mount is a conflict Icecast will not resolve for us — so the API refuses
 * while B is on AutoDJ and says why.
 *
 * A relay is a process, kept in memory and listed here. It does not survive a
 * panel restart: after a restart the source station is still on air but nobody is
 * publishing to B until the operator presses start again. That is stated in the
 * card rather than hidden, because a silent station that looks "on" is worse than
 * one an operator knows to start.
 */
import { type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { spawnCapped } from "./engine-limits";
import { isIcecastFamily } from "./engines";
import { stationDir } from "./streams";
import type { StationRow } from "./types";

const FFMPEG = process.env.FFMPEG_BIN || "/usr/bin/ffmpeg";

type Relay = {
  targetId: string;
  sourceId: string;
  child: ChildProcess;
  logFd: number;
  startedAt: number;
};

const relays = new Map<string, Relay>();

export function simulcastAvailable(): boolean {
  try {
    return fs.existsSync(/* turbopackIgnore: true */ FFMPEG);
  } catch {
    return false;
  }
}

function mountOf(st: StationRow): string {
  return st.mount.startsWith("/") ? st.mount : `/${st.mount}`;
}

export type StartRelay = { ok: true } | { ok: false; error: string };

export function startSimulcast(target: StationRow, source: StationRow): StartRelay {
  if (target.id === source.id) return { ok: false, error: "A station cannot simulcast itself." };
  if (target.kind !== "audio" || source.kind !== "audio") {
    return { ok: false, error: "Simulcast is for audio stations. Video simulcast is not supported yet." };
  }
  if (!isIcecastFamily(target.engine) || !isIcecastFamily(source.engine)) {
    return { ok: false, error: "Both stations must run an Icecast engine for simulcast." };
  }
  if (!simulcastAvailable()) {
    return { ok: false, error: `ffmpeg is not installed on this server (expected at ${FFMPEG}).` };
  }
  if (source.status !== "running") {
    return { ok: false, error: "The source station is not running." };
  }
  if (target.status !== "running") {
    return { ok: false, error: "Start the station that should carry the show first." };
  }
  if (target.autodjEnabled) {
    return {
      ok: false,
      error: "Stop the AutoDJ on this station first — two sources cannot publish to one mount.",
    };
  }

  stopSimulcast(target.id);

  const logDir = path.join(stationDir(target.id), "logs");
  fs.mkdirSync(logDir, { recursive: true });
  const logFd = fs.openSync(path.join(logDir, "simulcast.log"), "a");
  const bitrate = Math.max(32, Math.min(320, target.bitrate || 128));
  const sourceUrl = `http://127.0.0.1:${source.port}${mountOf(source)}`;
  const targetUrl = `icecast://source:${encodeURIComponent(target.sourcePassword)}@127.0.0.1:${target.port}${mountOf(target)}`;

  const child = spawnCapped(
    FFMPEG,
    [
      "-hide_banner",
      "-loglevel",
      "warning",
      "-re",
      "-i",
      sourceUrl,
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
      targetUrl,
    ],
    { stdio: ["ignore", logFd, logFd] },
    // A relay is a station carrying another station's show; it is capped under
    // the carrying station's key, because that is whose share it is.
    {
      key: target.id,
      kind: "ffmpeg",
      onNote: (note) => {
        try {
          fs.appendFileSync(path.join(logDir, "simulcast.log"), `${note}\n`);
        } catch {
          /* best effort */
        }
      },
    }
  );

  const relay: Relay = { targetId: target.id, sourceId: source.id, child, logFd, startedAt: Date.now() };
  relays.set(target.id, relay);
  const finish = () => stopSimulcast(target.id);
  child.on("error", finish);
  child.on("close", finish);

  return { ok: true };
}

export function stopSimulcast(targetId: string): void {
  const relay = relays.get(targetId);
  if (!relay) return;
  relays.delete(targetId);
  relay.child.kill("SIGTERM");
  const kill = setTimeout(() => relay.child.kill("SIGKILL"), 2000);
  relay.child.once("close", () => clearTimeout(kill));
  try {
    fs.closeSync(relay.logFd);
  } catch {
    /* already closed */
  }
}

export function simulcastStatus(targetId: string): { active: boolean; sourceId: string | null; startedAt: string | null } {
  const relay = relays.get(targetId);
  return relay
    ? { active: true, sourceId: relay.sourceId, startedAt: new Date(relay.startedAt).toISOString() }
    : { active: false, sourceId: null, startedAt: null };
}
