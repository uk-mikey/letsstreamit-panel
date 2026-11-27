/**
 * Scheduler heartbeat (Cronitor) — feature 3.
 *
 * The panel's 60-second loop does the work nobody else notices: reconcile
 * engines, poll listeners, register recordings, fire reminders. If that loop
 * dies, everything looks fine until a station stops being watched. A heartbeat
 * turns that silence into an alert.
 *
 * Without CRONITOR_PING_KEY the loop still records its ticks locally, so
 * Admin → Integrations and /api/status can report the loop age, and the
 * endpoint simply reports "not configured".
 *
 * The ping key and monitor name are whatever is in force for their variables —
 * the server's own environment, or the values saved in Admin → Integrations
 * (src/lib/integration-env.ts).
 */

import { integrationValue } from "./integration-env";

const PING_BASE = "https://cronitor.link/p";

type HeartbeatState = "run" | "complete" | "fail";

type Local = {
  lastPingAt: number;
  lastOkAt: number;
  lastError: string | null;
  ticks: number;
  pings: number;
};

const globalHb = globalThis as unknown as { __lsiHb?: Local };

function local(): Local {
  if (!globalHb.__lsiHb) {
    globalHb.__lsiHb = { lastPingAt: 0, lastOkAt: 0, lastError: null, ticks: 0, pings: 0 };
  }
  return globalHb.__lsiHb;
}

function key(): string {
  return integrationValue("CRONITOR_PING_KEY");
}

function monitor(): string {
  return integrationValue("CRONITOR_MONITOR") || "scheduler";
}

export function heartbeatConfigured(): boolean {
  return key() !== "";
}

/**
 * Ping the heartbeat. `state=run` at the start of a tick, `complete` when it
 * finished, `fail` (with a message) when it threw. Never awaited by the caller
 * for correctness — a heartbeat must not slow the loop down.
 */
export async function pingHeartbeat(
  state: HeartbeatState,
  message?: string
): Promise<{ ok: boolean; sent: boolean; error?: string }> {
  const l = local();
  l.lastPingAt = Date.now();
  l.ticks += 1;
  if (state === "fail") {
    l.lastError = message || "scheduler tick failed";
  } else if (state === "complete") {
    l.lastOkAt = Date.now();
    l.lastError = null;
  }

  const pingKey = key();
  if (!pingKey) return { ok: state !== "fail", sent: false, error: "Heartbeat is not configured — add its ping key in Admin → Integrations." };

  const url = new URL(`${PING_BASE}/${encodeURIComponent(pingKey)}/${encodeURIComponent(monitor())}`);
  url.searchParams.set("state", state);
  if (message) url.searchParams.set("msg", message.slice(0, 200));

  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(5000), cache: "no-store" });
    l.pings += 1;
    return { ok: res.ok, sent: true, error: res.ok ? undefined : `Heartbeat ping failed: HTTP ${res.status}` };
  } catch (err) {
    return { ok: false, sent: true, error: `Heartbeat ping failed: ${(err as Error).message}` };
  }
}

/**
 * Loop health for the admin console and /api/status. `ageMs` grows while the
 * scheduler is wedged, which is exactly what the heartbeat watches for.
 */
export function heartbeatStatus(intervalMs = 60_000): {
  configured: boolean;
  monitor: string;
  ticks: number;
  pings: number;
  lastPingAgoMs: number | null;
  lastOkAgoMs: number | null;
  stale: boolean;
  lastError: string | null;
} {
  const l = local();
  const now = Date.now();
  const stale = l.lastPingAt === 0 ? true : now - l.lastPingAt > intervalMs * 3;
  return {
    configured: heartbeatConfigured(),
    monitor: monitor(),
    ticks: l.ticks,
    pings: l.pings,
    lastPingAgoMs: l.lastPingAt === 0 ? null : now - l.lastPingAt,
    lastOkAgoMs: l.lastOkAt === 0 ? null : now - l.lastOkAt,
    stale,
    lastError: l.lastError,
  };
}
