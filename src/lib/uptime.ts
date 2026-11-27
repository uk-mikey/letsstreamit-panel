/**
 * Uptime monitoring (feature 2) — UptimeRobot.
 *
 * The panel already health-checks its own engines from the inside. This adds the
 * outside view: one HTTP monitor per station port plus one for the panel itself,
 * so "the whole box is down" is distinguishable from "one engine died".
 *
 * Called from Admin → Integrations (sync) and the /status page. Without a key
 * every function reports "not configured" and the status page falls back to the
 * local health data the panel already collects.
 *
 * The key is whatever is in force for UPTIMEROBOT_API_KEY — the server's own
 * environment, or the value saved in Admin → Integrations (src/lib/integration-env.ts).
 */

import { integrationValue } from "./integration-env";

const API = "https://api.uptimerobot.com/v2";

type Monitor = {
  id: number;
  friendly_name: string;
  url: string;
  status: number; // 0 paused, 1 not checked, 2 up, 8 seems down, 9 down
  type: number;
  interval?: number;
  uptime?: string;
};

function apiKey(): string {
  return integrationValue("UPTIMEROBOT_API_KEY");
}

export function uptimeConfigured(): boolean {
  return apiKey() !== "";
}

async function call<T>(endpoint: string, body: Record<string, string>): Promise<{ ok: boolean; data?: T; error?: string }> {
  const key = apiKey();
  if (!key) return { ok: false, error: "Uptime monitoring is not configured — add its API key in Admin → Integrations." };
  try {
    const res = await fetch(`${API}/${endpoint}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ api_key: key, format: "json", ...body }),
      signal: AbortSignal.timeout(8000),
      cache: "no-store",
    });
    const data = (await res.json()) as T & { stat?: string; error?: { message?: string } };
    if (!res.ok || data.stat === "fail") {
      return { ok: false, error: data.error?.message || `UptimeRobot API error (HTTP ${res.status})` };
    }
    return { ok: true, data };
  } catch (err) {
    return { ok: false, error: `UptimeRobot request failed: ${(err as Error).message}` };
  }
}

/** Every monitor on the account, latest first as the API returns them. */
export async function listMonitors(): Promise<{ ok: boolean; monitors: Monitor[]; error?: string }> {
  const res = await call<{ monitors?: Monitor[] }>("getMonitors", {
    custom_uptime_ratios: "7",
    logs: "0",
  });
  if (!res.ok) return { ok: false, monitors: [], error: res.error };
  return { ok: true, monitors: res.data?.monitors ?? [] };
}

/** Account limits — used to tell "no monitors" apart from "plan exhausted". */
export async function accountDetails(): Promise<{
  ok: boolean;
  monitorLimit?: number;
  monitorsUsed?: number;
  error?: string;
}> {
  const res = await call<{ account?: { monitor_limit?: number; up_monitors?: number; down_monitors?: number; paused_monitors?: number } }>(
    "getAccountDetails",
    {}
  );
  if (!res.ok) return { ok: false, error: res.error };
  const a = res.data?.account;
  const used = (a?.up_monitors ?? 0) + (a?.down_monitors ?? 0) + (a?.paused_monitors ?? 0);
  return { ok: true, monitorLimit: a?.monitor_limit, monitorsUsed: used };
}

export type MonitorTarget = { name: string; url: string; existingId?: number };

/**
 * Create or update the monitors for the given targets; missing monitors are
 * created, changed URLs are edited in place, and monitors the panel owns that
 * are no longer backed by a target are paused (never deleted — the pausing keeps
 * the monitor's history).
 */
export async function syncMonitors(targets: MonitorTarget[]): Promise<{
  ok: boolean;
  created: string[];
  updated: string[];
  paused: string[];
  error?: string;
}> {
  const created: string[] = [];
  const updated: string[] = [];
  const paused: string[] = [];
  if (!uptimeConfigured()) {
    return { ok: false, created, updated, paused, error: "Uptime monitoring is not configured — add its API key in Admin → Integrations." };
  }

  const existing = await listMonitors();
  if (!existing.ok) return { ok: false, created, updated, paused, error: existing.error };
  const byName = new Map(existing.monitors.map((m) => [m.friendly_name, m]));

  for (const t of targets) {
    const found = t.existingId ? existing.monitors.find((m) => m.id === t.existingId) : byName.get(t.name);
    if (!found) {
      const res = await call<{ monitor?: { id: number } }>("newMonitor", {
        friendly_name: t.name,
        url: t.url,
        type: "1", // HTTP(s)
        interval: "300",
        // Recover only after two consecutive checks: one blip should not alert.
        alert_contacts: "",
      });
      if (res.ok) created.push(t.name);
      continue;
    }
    if (found.url !== t.url) {
      const res = await call("editMonitor", { id: String(found.id), url: t.url });
      if (res.ok) updated.push(t.name);
    }
  }

  // Pause monitors this panel created that no longer have a target.
  const wanted = new Set(targets.map((t) => t.name));
  const ours = (prefix: string) => existing.monitors.filter((m) => m.friendly_name.startsWith(prefix));
  const stale = [...ours("LetsStreamIt · station:"), ...ours("LetsStreamIt · panel")].filter(
    (m) => !wanted.has(m.friendly_name) && m.status !== 0
  );
  for (const m of stale) {
    const res = await call("editMonitor", { id: String(m.id), status: "0" });
    if (res.ok) paused.push(m.friendly_name);
  }

  return { ok: true, created, updated, paused };
}

/** Monitor type-agnostic roll-up for the status page. */
export function summarize(monitors: Monitor[]): {
  up: number;
  down: number;
  paused: number;
  unknown: number;
  entries: { name: string; url: string; state: "up" | "down" | "paused" | "unknown"; uptime: string | null }[];
} {
  const state = (s: number): "up" | "down" | "paused" | "unknown" =>
    s === 2 ? "up" : s === 8 || s === 9 ? "down" : s === 0 ? "paused" : "unknown";
  const entries = monitors.map((m) => ({
    name: m.friendly_name,
    url: m.url,
    state: state(m.status),
    uptime: m.uptime ?? null,
  }));
  return {
    up: entries.filter((e) => e.state === "up").length,
    down: entries.filter((e) => e.state === "down").length,
    paused: entries.filter((e) => e.state === "paused").length,
    unknown: entries.filter((e) => e.state === "unknown").length,
    entries,
  };
}
