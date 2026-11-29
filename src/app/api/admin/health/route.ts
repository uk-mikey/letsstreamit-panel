import { asc, desc, eq } from "drizzle-orm";
import { isResponse, requireUserApi } from "@/lib/auth";
import { db } from "@/lib/db";
import { listenerStats, stations, users } from "@/lib/schema";
import { engineAvailabilities, enginePaths, engineReport, stationStatus, BASE_DIR } from "@/lib/streams";
import { serverInfo } from "@/lib/server-info";
import { ingestRunning, videoAvailabilities, videoStatus, BIN as VIDEO_BIN } from "@/lib/video";
import { getPortRange, getSetting } from "@/lib/settings";
import { applyPanelPorts, panelPortsReport } from "@/lib/panel-listener";
import { APP_VERSION } from "@/lib/version";

export const dynamic = "force-dynamic";

export async function GET() {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  if (user.role !== "admin") return Response.json({ error: "Forbidden" }, { status: 403 });

  try {
    const allStations = await db().select().from(stations).orderBy(asc(stations.port));
    const userCount = await db().select({ id: users.id }).from(users);
    const range = await getPortRange();

    // Which ports the panel answers on (src/lib/panel-ports.ts). Re-applying the
    // saved choice here is the self-heal that costs nothing: a port that was busy
    // at boot, or that needed a privilege the process did not have yet, is tried
    // again on every poll — and whatever is still not up comes back with the
    // sentence explaining it, which the Server card shows.
    let panel = panelPortsReport();
    try {
      panel = await applyPanelPorts(await getSetting("panel_ports"));
    } catch (err) {
      console.error("[admin] panel ports:", (err as Error).message);
    }

    // Live-video stations are asked about their own path on the ingest, which is
    // what answers "is this station on air and how many are watching". Only the
    // video stations are asked, and each answer is awaited here so the two
    // halves of the page (audio engine state, video state) are ready together:
    // this route is polled every 10 seconds and must not serialise the ingest
    // calls behind the per-station process checks.
    const [stationHealth, videoRows] = await Promise.all([
      Promise.all(
        allStations.map(async (st) => {
          const runtime = await stationStatus(st);
          return {
            id: st.id,
            name: st.name,
            engine: st.engine,
            kind: st.kind,
            port: st.port,
            status: runtime.engineRunning ? "running" : st.status === "running" ? "starting" : st.status,
            engineRunning: runtime.engineRunning,
            autodjRunning: runtime.autodjRunning,
            listening: runtime.listening,
            lastError: st.lastError,
          };
        })
      ),
      Promise.all(
        allStations
          .filter((st) => st.kind === "video")
          .map(async (st) => ({ id: st.id, status: await videoStatus(st.streamKey, st.engine) }))
      ),
    ]);
    // One convention for both kinds: `live` and `viewers` are always present and
    // read `null` for a radio station, whose liveness is the engine and its
    // listener count, not an ingest path. An ingest that is down makes
    // videoStatus answer offline, so a video station never disappears from this
    // list — it reads as not live, which is what an operator needs to see.
    const videoById = new Map(videoRows.map((row) => [row.id, row.status]));
    const stationRows = stationHealth.map((st) => {
      const video = videoById.get(st.id);
      return {
        ...st,
        live: video ? video.live : null,
        viewers: video ? video.viewers : null,
      };
    });

    // aggregate listeners (last sample per running station)
    const runningIds = allStations.filter((s) => s.status === "running").map((s) => s.id);
    let totalListeners = 0;
    for (const sid of runningIds) {
      const rows = await db()
        .select({ listeners: listenerStats.listeners })
        .from(listenerStats)
        .where(eq(listenerStats.stationId, sid))
        .orderBy(desc(listenerStats.id))
        .limit(1);
      if (rows[0]) totalListeners += rows[0].listeners;
    }

    return Response.json({
      ok: true,
      now: new Date().toISOString(),
      // The machine itself: load, memory, the volume the panel keeps media and
      // engine runtime on, and the facts that identify this server. Measured
      // here rather than in the browser, and measured on `BASE_DIR` — the
      // volume a station's AutoDJ library is actually written to — so the
      // figure the overview warns about is the one an upload would hit.
      server: serverInfo(BASE_DIR),
      engines: engineAvailabilities(),
      enginePaths: enginePaths(),
      // Why an engine is not usable, not just that it is not: a binary that is
      // present without its executable bit is a different problem (and a
      // different fix) from one that was never installed, and the Overview card
      // names it rather than calling both "missing".
      engineTrouble: Object.fromEntries(engineReport().map((one) => [one.id, one.trouble ?? null])),
      video: {
        ...videoAvailabilities(),
        // All ingests can run side by side on their own RTMP ports. The
        // aggregate stays for callers that only ask "is video up at all";
        // the per-engine map is what the Environment card labels.
        ingestRunning:
          ingestRunning("mediamtx") ||
          ingestRunning("srs") ||
          ingestRunning("red5") ||
          ingestRunning("red5free") ||
          ingestRunning("nginx"),
        ingestRunningByEngine: {
          mediamtx: ingestRunning("mediamtx"),
          srs: ingestRunning("srs"),
          red5: ingestRunning("red5"),
          red5free: ingestRunning("red5free"),
          nginx: ingestRunning("nginx"),
        },
        paths: VIDEO_BIN,
        // Totals for the dashboard's Streaming engines card: how many stations
        // are on the ingest at all, how many are broadcasting right now, and
        // what that adds up to in viewers.
        stations: videoRows.length,
        live: videoRows.filter((row) => row.status.live).length,
        viewers: videoRows.reduce((total, row) => total + row.status.viewers, 0),
      },
      portRange: range,
      panel,
      counts: {
        stations: allStations.length,
        running: stationHealth.filter((s) => s.status === "running").length,
        users: userCount.length,
        listeners: totalListeners,
      },
      stations: stationRows,
      smtpConfigured: !!process.env.SMTP_HOST,
      node: process.version,
      uptimeSec: Math.round(process.uptime()),
      // The release this process is running — the Server card names it, and the
      // update check beside it asks the feed whether there is a newer one.
      release: APP_VERSION,
    });
  } catch (err) {
    console.error("[admin] health failed:", err);
    return Response.json({ error: "Health check failed: " + (err as Error).message }, { status: 500 });
  }
}
