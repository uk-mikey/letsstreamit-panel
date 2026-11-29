import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { desc, eq } from "drizzle-orm";
import { db } from "./db";
import { healthEvents } from "./schema";
import { isIcecast, isShoutcast, isVideoEngine, mediaDir, probePort, stationDir, stationStatus } from "./streams";
import { isHlsEngine } from "./engines";
import { videoStatus } from "./video";
import { mediaBudget, dirUsageBytes } from "./media-guard";
import type { StationRow } from "./types";
const run = promisify(execFile);
export type HealthStatus = { error: string } | { checkedAt: string; available: boolean; harborListening: boolean; source: string; runtime: { engineRunning: boolean; autodjRunning: boolean }; storage: { freeBytes: number | null; quotaBytes: number; runtimeBytes: number; usedBytes: number }; audio: Audio; events: { kind: string; detail: string; ts: string }[] };
export type Audio = { status: "not-sampled" | "signal" | "silence" | "unavailable"; detail: string };
export async function stationHealth(st: StationRow, sample: boolean): Promise<HealthStatus> {
 const [runtime, storage, events, harbor] = await Promise.all([stationStatus(st), mediaBudget(mediaDir(st.id), st.diskQuotaMb), db().select({ kind: healthEvents.kind, detail: healthEvents.detail, ts: healthEvents.ts }).from(healthEvents).where(eq(healthEvents.stationId, st.id)).orderBy(desc(healthEvents.ts)).limit(30), st.port + 1000 <= 65535 ? probePort(st.port + 1000) : Promise.resolve(false)]);
 let available = false; let source: "connected" | "disconnected" | "unknown" = "unknown";
   // A live-video station is served by a shared MediaMTX/SRS/Red5 Pro/NGINX RTMP ingest, not by a
 // server of its own: the engine "answers" when its ingest is up, and a source
 // is "connected" when this station's own publish path is live. Asking its port
 // would only ever report a station that is on air as unavailable.
 if (st.kind === "video" || isVideoEngine(st.engine)) {
  const video = await videoStatus(st.streamKey, st.engine);
  available = video.ingestUp;
  source = video.live ? "connected" : "disconnected";
 } else try {
  // Icecast 2 and Icecast KH share one status document.
  const icecast = isIcecast(st.engine);
  const url = icecast
    ? `http://127.0.0.1:${st.port}/status-json.xsl`
    : st.engine === "shoutcast1"
      ? `http://127.0.0.1:${st.port}/7.html`
      : `http://127.0.0.1:${st.port}/stats?json=1`;
  const response = await fetch(url, { signal: AbortSignal.timeout(3000), cache: "no-store" });
  if (response.ok) {
   available = true; const data = await response.json();
   if (icecast) { const raw = data.icestats?.source; const mounts = Array.isArray(raw) ? raw : raw ? [raw] : []; source = mounts.some((m: { listenurl?: string }) => { try { return new URL(m.listenurl || "").pathname === st.mount; } catch { return false; } }) ? "connected" : "disconnected"; }
   else if (st.engine === "shoutcast1") { const line = String(await response.text()).replace(/<[^>]*>/g, "").split(","); source = Number(line[0]) > 0 ? "connected" : "disconnected"; }
   else if (data.streamstatus !== undefined) source = Number(data.streamstatus) === 1 ? "connected" : "disconnected";
  }
 } catch { /* explicit unavailable status below */ }
 // The origin answering is not the same as HLS being available: ffmpeg is the
 // process that actually writes the manifest, and a dead packager leaves the
 // origin healthy while every player gets a 404. Surface that as unavailable
 // rather than calling a station with no playable HLS healthy.
 if (isHlsEngine(st.engine) && !runtime.hlsRunning) available = false;
 let audio: Audio = { status: "not-sampled", detail: "Run the six-second audio sample to decode the published mount." };
 if (sample) {
  if (st.kind === "video") audio = { status: "unavailable", detail: "Audio sampling currently supports radio stations only." };
  else try {
   const engineIsIcecast = isIcecast(st.engine);
   const engineIsDnas = isShoutcast(st.engine);
   const mount = engineIsIcecast ? st.mount : engineIsDnas ? "/;stream" : "/";;
   const { stderr } = await run("ffmpeg", ["-hide_banner", "-nostdin", "-rw_timeout", "5000000", "-i", `http://127.0.0.1:${st.port}${mount}`, "-t", "6", "-vn", "-af", "volumedetect", "-f", "null", "-"], { timeout: 12000, maxBuffer: 128000 });
   const match = /mean_volume:\s*(-?[\d.]+|-?inf) dB/i.exec(stderr);
   if (!match) audio = { status: "unavailable", detail: "No decoded volume measurement was returned." };
   else {
    // ffmpeg prints "-inf" for digital silence — it must read as silence, not as signal.
    const raw = match[1].toLowerCase();
    const level = raw.endsWith("inf") ? (raw.startsWith("-") ? -Infinity : Infinity) : Number(raw);
    audio = Number.isNaN(level)
      ? { status: "unavailable", detail: "The decoded volume could not be read." }
      : { status: level <= -50 ? "silence" : "signal", detail: `Six-second mean level: ${Number.isFinite(level) ? level : "−inf"} dBFS. Silence warning threshold: −50 dBFS.` };
   }   } catch { audio = { status: "unavailable", detail: "Audio could not be sampled. Check the source connection and that ffmpeg is installed." }; }
 }
 return { checkedAt: new Date().toISOString(), available, harborListening: harbor, source, runtime, storage: { ...storage, runtimeBytes: dirUsageBytes(stationDir(st.id)) }, audio, events: events.map((e) => ({ kind: e.kind, detail: e.detail, ts: e.ts.toISOString() })) };
}
