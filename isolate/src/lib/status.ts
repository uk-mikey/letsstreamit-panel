/**
 * Panel and engine status (feature 2) — the data behind /status, /api/status and
 * the uptime monitor sync.
 *
 * Everything here works without any third-party service: the panel knows its own
 * database, its scheduler heartbeat and every station's engine. UptimeRobot (or
 * any external checker) then adds the outside-in view on top.
 */
import { desc, eq } from "drizzle-orm";
import { db } from "./db";
import { listenerStats, stations } from "./schema";
import { publicHost } from "./settings";
import { heartbeatStatus } from "./heartbeat";
import { summarize, uptimeConfigured, listMonitors, type MonitorTarget } from "./uptime";
import { flagCount } from "./fingerprint";

export type StationStatus = {
  id: string;
  name: string;
  slug: string | null;
  engine: string;
  kind: string;
  port: number;
  status: string;
  onAir: boolean;
  listeners: number | null;
  statusPageUrl: string;
};

export type StatusSnapshot = {
  ok: boolean;
  at: string;
  panel: {
    url: string;
    version: string;
    database: "up" | "down";
    databaseLatencyMs: number | null;
    scheduler: ReturnType<typeof heartbeatStatus>;
  };
  stations: StationStatus[];
  uptime: {
    configured: boolean;
    up: number;
    down: number;
    paused: number;
    unknown: number;
    monitors: { name: string; url: string; state: string; uptime: string | null }[];
    error?: string;
  };
  abuseFlags24h: number;
};

/**
 * Panel origin used for monitor URLs and self-links. It lives in its own
 * module (src/lib/panel-origin.ts) so a route that only needs this one helper
 * does not pull in this layer's mailer and uptime client.
 */
export { panelOrigin } from "./panel-origin";
import { panelOrigin } from "./panel-origin";

/** Cheap liveness probe for the panel itself (used by /api/health). */
export async function databaseUp(): Promise<{ ok: boolean; latencyMs: number | null }> {
  const started = Date.now();
  try {
    await db().execute("select 1");
    return { ok: true, latencyMs: Date.now() - started };
  } catch {
    return { ok: false, latencyMs: null };
  }
}

/**
 * The HTTP targets worth watching from outside: the panel's health endpoint plus
 * one per station engine (the engine's own status page, which answers even when
 * no source is connected).
 */
export async function monitorTargets(requestHost?: string | null): Promise<MonitorTarget[]> {
  const origin = panelOrigin(requestHost);
  const rows = await db().select().from(stations);
  const bareHost = await publicHost(requestHost ?? null);
  return [
    { name: "LetsStreamIt · panel", url: `${origin}/api/health` },
    ...rows.map((st) => ({
      name: `LetsStreamIt · station:${st.name}`,
      url: `http://${bareHost}:${st.port}/`,
    })),
  ];
}

/**
 * One snapshot for the status page: database, scheduler, stations and — when
 * UptimeRobot is configured — the external monitors, including their uptime.
 */
export async function statusSnapshot(requestHost?: string | null): Promise<StatusSnapshot> {
  const origin = panelOrigin(requestHost);
  const [dbState, stationRows] = await Promise.all([databaseUp(), db().select().from(stations)]);

  // Newest listener count per station (one bounded query, like the directory).
  const counts = new Map<string, number>();
  for (const st of stationRows) {
    const last = await db()
      .select({ listeners: listenerStats.listeners })
      .from(listenerStats)
      .where(eq(listenerStats.stationId, st.id))
      .orderBy(desc(listenerStats.ts))
      .limit(1);
    if (last[0]) counts.set(st.id, last[0].listeners);
  }

  const bareHost = await publicHost(requestHost ?? null);
  const list: StationStatus[] = stationRows.map((st) => ({
    id: st.id,
    name: st.name,
    slug: st.slug,
    engine: st.engine,
    kind: st.kind,
    port: st.port,
    status: st.status,
    onAir: st.status === "running",
    listeners: counts.has(st.id) ? (counts.get(st.id) as number) : null,
    statusPageUrl: `http://${bareHost}:${st.port}/`,
  }));

  let uptime: StatusSnapshot["uptime"] = {
    configured: false,
    up: 0,
    down: 0,
    paused: 0,
    unknown: 0,
    monitors: [],
  };
  if (uptimeConfigured()) {
    const live = await listMonitors();
    if (live.ok) {
      const summary = summarize(live.monitors);
      uptime = {
        configured: true,
        up: summary.up,
        down: summary.down,
        paused: summary.paused,
        unknown: summary.unknown,
        monitors: summary.entries,
      };
    } else {
      uptime = { ...uptime, configured: true, error: live.error };
    }
  }

  return {
    ok: dbState.ok && !heartbeatStatus().stale,
    at: new Date().toISOString(),
    panel: {
      url: origin,
      version: process.env.npm_package_version || "1.0.0",
      database: dbState.ok ? "up" : "down",
      databaseLatencyMs: dbState.latencyMs,
      scheduler: heartbeatStatus(),
    },
    stations: list,
    uptime,
    abuseFlags24h: await flagCount(24).catch(() => 0),
  };
}
