import { desc, eq, sql } from "drizzle-orm";
import { db } from "./db";
import { artistFollows, healthEvents, listenerStats, recordings, songRequests, stations } from "./schema";
import { isIcecast, isVideoEngine, mediaDir, reconcile, stationBitrate } from "./streams";
import { cleanupAbandonedUploads } from "./media-guard";
import { recordUsage, usageDay, usageSample } from "./usage";
import { isHlsEngine } from "./engines";
import { videoStatus } from "./video";
import { monitorRadio } from "./radio-monitor";
import { autoRenewIfNeeded } from "./acme";
import { recordTrack } from "./history";
import { dispatchWebhooks } from "./webhooks";
import { refreshRotation } from "./rotation";
import { getNowPlaying } from "./nowplaying";
import { pollTranscriptions, registerRecordings } from "./recordings";
import { notify, remindUpcomingShows } from "./notify";
import { pushRequestPlaying, pushShowReminders } from "./push";
import { reportError } from "./errors";
import { runTick } from "./plugins/registry";
import { pingHeartbeat } from "./heartbeat";
import { archiveConfigured, archiveRecording } from "./archive";
import { reindex, searchConfigured } from "./search";
import { syncMonitors, uptimeConfigured } from "./uptime";
import { monitorTargets } from "./status";
import { runDueStationEmail } from "./digest";
import { tickChatBot } from "./chat-bot";
import { tickAutomations } from "./automations";
import { tickWebPush } from "./web-push-alerts";
import { pruneTuneOut } from "./tune-out";
import type { StationRow } from "./types";

/**
 * How often the scheduler samples. The same number is the width of one usage
 * sample: a poll that reported listeners and then claimed a different span
 * would make every station's listener-hours wrong by the same factor.
 */
const TICK_MS = 60_000;
const TICK_SECONDS = TICK_MS / 1000;

/** Poll one station's engine stats endpoint for current listener count. */
async function pollListeners(st: (typeof stations.$inferSelect)): Promise<number | null> {
  try {
    // A video station's audience is the readers of its own path on MediaMTX,
    // SRS, Red5 Free, Red5 Pro or NGINX RTMP, read from that ingest's API. Its port speaks RTMP/HLS and nothing else,
    // so the branches below would record a failed poll — and a station that is
    // watched by a hundred people would read as nobody listening.
    if (st.kind === "video" || isVideoEngine(st.engine)) {
      return (await videoStatus(st.streamKey, st.engine)).viewers;
    }
    // HLS has no listener count of its own: the origin sees only the ffmpeg
    // packager, while viewers request segments from the panel. Recording 1 would
    // make every HLS station look like it has one permanent listener.
    if (isHlsEngine(st.engine)) return null;
    // Icecast 2, Icecast KH and RSAS all answer /status-json.xsl, mounts and all.
    if (isIcecast(st.engine)) {
      const res = await fetch(`http://127.0.0.1:${st.port}/status-json.xsl`, {
        signal: AbortSignal.timeout(4000),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as {
        icestats?: { source?: unknown };
      };
      const src = data.icestats?.source;
      if (!src) return 0;
      const list = Array.isArray(src) ? src : [src];
      // Sum listeners across mounts of this station (one mount normally)
      let total = 0;
      for (const s of list) {
        const listeners = (s as { listeners?: number }).listeners;
        if (typeof listeners === "number") total += listeners;
      }
      return total;
    }
    // Shoutcast 1.9.8 has no JSON stats; /7.html speaks HTTP/0.9 and its bare
    // body line begins with the listener count.
    if (st.engine === "shoutcast1") {
      const res = await fetch(`http://127.0.0.1:${st.port}/7.html`, {
        signal: AbortSignal.timeout(4000),
      });
      if (!res.ok) return null;
      const line = (await res.text()).replace(/<[^>]*>/g, "").split(",");
      const count = Number(line[0]);
      return Number.isFinite(count) ? count : null;
    }
    // Shoutcast: stats endpoint requires admin password; we pass source password
    // only when configured to do so. DNAS /stats?pass= with json=1.
    const res = await fetch(
      `http://127.0.0.1:${st.port}/stats?json=1&pass=${encodeURIComponent(st.sourcePassword)}`,
      { signal: AbortSignal.timeout(4000) }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as { currentlisteners?: number };
    return typeof data.currentlisteners === "number" ? data.currentlisteners : null;
  } catch {
    return null;
  }
}

async function pollOnce(): Promise<void> {
  const running = await db().select().from(stations).where(eq(stations.status, "running"));
  if (running.length === 0) return;

  for (const st of running) {
    try { await monitorRadio(st); } catch (err) { await reportError(err, { path: "scheduler:audio-monitor" }); }
    const listeners = await pollListeners(st);
    try {
      await trackOnce(st);
    } catch (err) {
      console.error("[scheduler] track poll failed:", (err as Error).message);
    }
    try {
      await refreshRotation(st as unknown as StationRow);
    } catch (err) {
      console.error("[scheduler] rotation refresh failed:", (err as Error).message);
      await reportError(err, { path: "scheduler:rotation" });
    }
    // Recorded shows (feature 3): pick up files the engine has finished writing.
    if (st.recordShows) {
      try {
        await registerRecordings(st.id);
      } catch (err) {
        await reportError(err, { path: "scheduler:recordings" });
      }
    }
    if (listeners === null) continue;
    // peak = max listeners seen for this station recently (last row's peak)
    const last = await db()
      .select()
      .from(listenerStats)
      .where(eq(listenerStats.stationId, st.id))
      .orderBy(desc(listenerStats.ts))
      .limit(1);
    const prevPeak = last[0]?.peak ?? 0;
    const peak = Math.max(prevPeak, listeners);
    await db().insert(listenerStats).values({ stationId: st.id, listeners, peak });
    // Listener-hours and estimated transfer: the same sample, integrated over the
    // tick (src/lib/usage.ts). A video station's ingest reports no bitrate at
    // all, so its seconds are counted and its bytes are not invented.
    await recordUsage(
      st.id,
      usageSample(
        listeners,
        TICK_SECONDS,
        st.kind === "video" ? 0 : stationBitrate(st as unknown as StationRow)
      ),
      usageDay()
    );
  }
}

/**
 * Track history + webhooks (F2/F4): record the current title when it changes
 * and notify configured webhooks. Health events (F18) flip on offline/online
 * transitions so alerting never spams.
 */
const healthState = new Map<string, boolean>();

async function trackOnce(st: typeof stations.$inferSelect): Promise<void> {
  const now = await getNowPlaying(st as unknown as StationRow);
  const online = now.online;
  const wasOnline = healthState.get(st.id);
  if (wasOnline !== undefined && wasOnline !== online) {
    await db().insert(healthEvents).values({
      stationId: st.id,
      kind: online ? "recovered" : "down",
      detail: online ? "engine is answering again" : "engine stopped answering",
    });
    await dispatchWebhooks(
      st as unknown as StationRow,
      online ? "go_live" : "offline",
      online ? "stream is back online" : "engine stopped answering"
    );
  }
  healthState.set(st.id, online);

  if (now.title) {
    const entry = await recordTrack(st as unknown as StationRow, now.title, "autodj");
    if (entry) {
      const requests = await db().select().from(songRequests).where(eq(songRequests.stationId, st.id));
      const played: typeof requests = [];
      for (const request of requests.filter((r) => r.status === "queued" && (`${entry.artist || ""} ${entry.title}`).toLowerCase().includes(r.track.toLowerCase()))) {
        await db().update(songRequests).set({ status: "played", playedAt: new Date() }).where(eq(songRequests.id, request.id));
        played.push(request);
      }
      // "Your request is playing" (mobile push): the one notification a listener
      // is waiting for, raised here because this is the moment the panel knows the
      // requested track is the one on air. The requester is a label rather than an
      // account (`song_requests.requested_by` is free text), so this goes to the
      // station's subscribers as a station-wide event carrying the track.
      if (played.length > 0) {
        try {
          await pushRequestPlaying({
            station: { id: st.id, name: st.name, slug: st.slug },
            track: `${entry.artist ? entry.artist + " - " : ""}${entry.title}`,
            requestedBy: played[0]?.requestedBy ?? null,
          });
        } catch (err) {
          await reportError(err, { path: "scheduler:request-push" });
        }
      }
      await dispatchWebhooks(st as unknown as StationRow, "track", `${entry.artist ? entry.artist + " - " : ""}${entry.title}`);
      // Listener follows (feature 10): tell everyone following this artist.
      if (entry.artist) {
        try {
          const followers = await db()
            .select({ userId: artistFollows.userId })
            .from(artistFollows)
            .where(sql`lower(${artistFollows.artist}) = ${entry.artist.toLowerCase()}`);
          for (const f of followers) {
            await notify("artist_playing", {
              recipientId: f.userId,
              recipientLabel: f.userId,
              data: {
                artist: entry.artist,
                title: entry.title,
                stationId: st.id,
                stationName: st.name,
                slug: st.slug,
              },
            });
          }
        } catch (err) {
          await reportError(err, { path: "scheduler:artist-follows" });
        }
      }
    }
  }
}

/**
 * Offsite archive (feature 12): copy a couple of finished recordings per tick.
 * Bounded on purpose — an archive backlog must never hold up the engine poll.
 */
async function archiveNewRecordings(): Promise<void> {
  if (!archiveConfigured()) return;
  const rows = await db().select().from(recordings).where(eq(recordings.archiveStatus, "")).limit(2);
  for (const rec of rows) {
    const result = await archiveRecording({
      id: rec.id,
      stationId: rec.stationId,
      filePath: rec.filePath,
      archiveStatus: rec.archiveStatus,
    });
    if (!result.ok && result.error) console.warn("[scheduler] archive skipped:", result.error);
  }
}

let lastMaintenanceAt = 0;

/**
 * Hourly upkeep that does not need to run every minute: rebuild the search index
 * (feature 5) and sync the external uptime monitors (feature 2).
 */
async function periodicMaintenance(): Promise<void> {
  if (Date.now() - lastMaintenanceAt < 3_600_000) return;
  lastMaintenanceAt = Date.now();

  if (searchConfigured()) {
    const result = await reindex();
    if (!result.ok) console.warn("[scheduler] search reindex failed:", result.error);
  }
  if (uptimeConfigured()) {
    const result = await syncMonitors(await monitorTargets());
    if (!result.ok) console.warn("[scheduler] uptime sync failed:", result.error);
  }
  // Scheduled station email (src/lib/digest.ts): the weekly listener digest and
  // the monthly rights report. On the hourly gate, like the work above — a
  // digest does not need minute precision, and both guards refuse a repeat.
  // Tune-out rows are kept for six months: the analytics card reads 30 days, and
  // the table is behaviour, not an archive.
  try {
    const pruned = await pruneTuneOut(180);
    if (pruned > 0) console.log(`[scheduler] pruned ${pruned} old listener session(s)`);
  } catch (err) {
    console.warn("[scheduler] tune-out prune failed:", (err as Error).message);
  }
  // Abandoned upload temp files: a crash or killed upload leaves an
  // .upload-*.part in the station's media folder. Quota checks ignore these
  // files; this sweep reclaims the disk space too.
  try {
    const rows = await db().select({ id: stations.id }).from(stations);
    let removedUploads = 0;
    for (const row of rows) removedUploads += cleanupAbandonedUploads(mediaDir(row.id));
    if (removedUploads > 0) console.log(`[scheduler] removed ${removedUploads} abandoned upload temp file(s)`);
  } catch (err) {
    console.warn("[scheduler] upload temp cleanup failed:", (err as Error).message);
  }
  const email = await runDueStationEmail();
  if (email.digests + email.rights > 0) {
    console.log(`[scheduler] sent ${email.digests} digest(s) and ${email.rights} rights report(s)`);
  }
}

/**
 * Starts the in-process scheduler exactly once per server process.
 * - every 60s: poll listener stats for running stations
 * - every 60s: reconcile DB with real engine processes (restart-with-backoff)
 * - hourly gate: auto-renew the Let's Encrypt certificate when < 30d remain
 */
export function startScheduler(): void {
  const g = globalThis as unknown as { __lsiSched?: ReturnType<typeof setInterval> };
  if (g.__lsiSched) return;

  let ticking = false;
  const tick = async () => {
    if (ticking) return;
    ticking = true;
    try {
    // Heartbeat (feature 3): a dead or wedged loop is the failure nobody
    // notices from the outside, so the tick reports in before and after.
    await pingHeartbeat("run");
    let failure: string | null = null;
    try {
      await pollOnce();
    } catch (err) {
      failure = `poll: ${(err as Error).message}`;
      console.error("[scheduler] poll failed:", (err as Error).message);
    }
    try {
      await reconcile();
    } catch (err) {
      failure = failure ?? `reconcile: ${(err as Error).message}`;
      console.error("[scheduler] reconcile failed:", (err as Error).message);
    }
    try {
      await autoRenewIfNeeded();
    } catch (err) {
      console.error("[scheduler] acme renew check failed:", (err as Error).message);
    }
    // Time-based station automations (src/lib/automations.ts).
    try {
      await tickAutomations();
    } catch (err) {
      await reportError(err, { path: "scheduler:automations" });
    }
    // DJ chat bots: announce a station when it goes live (src/lib/chat-bot.ts).
    try {
      await tickChatBot();
    } catch (err) {
      await reportError(err, { path: "scheduler:chat-bot" });
    }
    // Web push to installed panel apps: shift starts and stream problems (src/lib/web-push-alerts.ts).
    try {
      await tickWebPush();
    } catch (err) {
      await reportError(err, { path: "scheduler:web-push" });
    }
    // Show reminders (feature 2) and finished episode transcripts (feature 4).
    try {
      await remindUpcomingShows();
    } catch (err) {
      await reportError(err, { path: "scheduler:reminders" });
    }
    // The same reminders to the listener app's registered devices. Separate from
    // the notification above on purpose: that one is per following account, this
    // one is per device, and the two audiences are not the same people.
    try {
      await pushShowReminders();
    } catch (err) {
      await reportError(err, { path: "scheduler:push-reminders" });
    }
    try {
      await pollTranscriptions();
    } catch (err) {
      await reportError(err, { path: "scheduler:transcripts" });
    }
    // Integrations upkeep: offsite archive + hourly search/uptime sync.
    try {
      await archiveNewRecordings();
    } catch (err) {
      await reportError(err, { path: "scheduler:archive" });
    }
    try {
      await periodicMaintenance();
    } catch (err) {
      await reportError(err, { path: "scheduler:maintenance" });
    }
    // Plugin tick event — after the panel's own work, never blocking it.
    try {
      await runTick();
    } catch (err) {
      console.error("[scheduler] plugin tick failed:", (err as Error).message);
    }
    await pingHeartbeat(failure ? "fail" : "complete", failure ?? undefined);
    } finally { ticking = false; }
  };

  g.__lsiSched = setInterval(tick, TICK_MS);
  // First pass shortly after boot (engines from previous run may need restart)
  setTimeout(tick, 5_000).unref?.();
}
