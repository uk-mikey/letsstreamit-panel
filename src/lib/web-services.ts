/**
 * The services that actually *serve* the certificate — reloading them.
 *
 * Issuing or renewing a Let's Encrypt certificate only writes files:
 * `<runtime>/certs/letsencrypt/current.pem`, `current.json` and the per-name
 * copies beside them. Nothing that is already running notices. That is the whole
 * reason "the panel says the certificate is valid, but the browser still shows
 * the old one" happens:
 *
 *   * **nginx** (and Caddy / Apache) reads its site config and any certificate
 *     path once, at startup, and keeps serving that until it is told to reload.
 *     A reload re-reads both without dropping a listener.
 *   * **Icecast** reads `current.pem` when a station starts, so a renewed
 *     certificate needs the station restarted — which cuts listeners for a few
 *     seconds, so it is never done behind the operator's back.
 *
 * Hence two levels, and the split is deliberate:
 *
 *   * {@link reloadWebServers} — safe, no listener drops, run automatically after
 *     every issuance, renewal and removal.
 *
 * A third consumer sits beside those two and is not a reload at all: **the
 * panel's own HTTPS listener** (port 443, src/lib/panel-listener.ts). An install
 * with nothing in front of it has no web server to reload, which is why a
 * certificate used to reach Icecast and nothing else — see `reloadPanelTls()`,
 * which swaps the pair on the running socket or brings the port up.
 *   * {@link applyCertificateToServices} — the explicit Admin → SSL action:
 *     reload the web server **and** restart the stations that are on air.
 *
 * Server-only, and every command is best effort: an install without systemd, or a
 * panel that is not allowed to reload nginx, must still be able to issue
 * certificates. A failure is reported as a sentence, never thrown.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { db } from "./db";
import { stations } from "./schema";
import { restartRunningEngines } from "./streams";
import { syncNginxSite } from "./nginx";
import { reloadPanelTls } from "./panel-listener";

export type WebServerInfo = {
  id: string;
  label: string;
  /** The unit name systemd and `service` know it by. */
  unit: string;
  /** The resolved binary path, or null when it is not installed. */
  binary: string | null;
  installed: boolean;
  /** true/false when systemd can answer, null when it cannot be determined. */
  active: boolean | null;
};

export type ServiceStep = {
  /** What was acted on: "nginx", "stations". */
  service: string;
  ok: boolean;
  /** A sentence an operator can read: what ran, or why nothing did. */
  detail: string;
};

type Candidate = { id: string; label: string; units: string[]; binaries: string[] };

/**
 * The reverse proxies this panel knows how to reload. Only these are ever run —
 * the binary name comes from this list, never from a request.
 */
const CANDIDATES: Candidate[] = [
  {
    id: "nginx",
    label: "nginx",
    units: ["nginx"],
    binaries: ["/usr/sbin/nginx", "/usr/bin/nginx", "/sbin/nginx"],
  },
  {
    id: "caddy",
    label: "Caddy",
    units: ["caddy"],
    binaries: ["/usr/bin/caddy", "/usr/local/bin/caddy", "/sbin/caddy"],
  },
  {
    id: "apache2",
    label: "Apache",
    units: ["apache2", "httpd"],
    binaries: ["/usr/sbin/apache2", "/usr/sbin/httpd", "/usr/sbin/apachectl"],
  },
];

/** Run a command, never throwing: an exit code and its output are the answer. */
function run(bin: string, args: string[], timeoutMs = 10_000): { ok: boolean; out: string } {
  try {
    const out = execFileSync(bin, args, {
      timeout: timeoutMs,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { ok: true, out: String(out).trim() };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    const out = `${e.stdout ?? ""}${e.stderr ?? ""}`.trim();
    return { ok: false, out: out || e.message || `${bin} ${args.join(" ")} failed` };
  }
}

function binaryOnPath(name: string): string | null {
  // Scan PATH directly instead of asking a shell. `name` is one of the
  // constants above, and this never builds a shell command at all.
  if (!/^[a-z0-9._-]+$/i.test(name) || name.includes("..")) return null;
  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    try {
      if (!fs.statSync(candidate).isFile()) continue;
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      /* not here, or not executable */
    }
  }
  return null;
}

function resolveBinary(candidate: Candidate): string | null {
  for (const p of candidate.binaries) {
    if (fs.existsSync(p)) return p;
  }
  return binaryOnPath(candidate.id === "apache2" ? "apache2" : candidate.id);
}

function systemd(): boolean {
  return fs.existsSync("/run/systemd/system");
}

/**
 * What reverse proxies are on this machine, and are they running?
 *
 * `active: null` is honest about a host without systemd — installed is all that
 * can be known — and a reload is still attempted there, because `service` and the
 * server's own signal command remain valid ways to reload.
 */
export function detectWebServers(): WebServerInfo[] {
  const hasSystemd = systemd();
  return CANDIDATES.map((candidate) => {
    const binary = resolveBinary(candidate);
    const installed = binary !== null;
    let active: boolean | null = null;
    if (installed && hasSystemd) {
      for (const unit of candidate.units) {
        const res = run("systemctl", ["is-active", unit], 4000);
        const state = res.out.trim();
        if (state === "active" || state === "activating" || state === "reloading") {
          active = true;
          break;
        }
        if (state === "inactive" || state === "failed" || state === "deactivating") {
          active = false;
          break;
        }
        // "unknown" / no such unit — try the next alias.
      }
    }
    return { id: candidate.id, label: candidate.label, unit: candidate.units[0], binary, installed, active };
  });
}

/** The servers worth reloading: installed, and not known to be stopped. */
export function activeWebServers(): WebServerInfo[] {
  return detectWebServers().filter((ws) => ws.installed && ws.active !== false);
}

export type ServiceCommand = { bin: string; args: string[]; note: string; restart?: boolean };

/**
 * The commands to try, best first — and the ordering is the point.
 *
 * Every **reload** comes before any **restart**. A reload re-reads config and
 * certificates without dropping a connection; a restart interrupts whatever is
 * being served, and for a radio panel that means listeners. So a restart is only
 * ever reached once *all* reload strategies have failed — including `service …
 * reload` and nginx's own `-s reload`, which are the fallbacks on a host where
 * the systemd unit is named differently or `systemctl reload` is unsupported.
 *
 * Pure (systemd-ness is passed in), so the ordering is checked in
 * scripts/verify-web-services.ts rather than only being reasoned about.
 */
export function reloadPlan(
  ws: Pick<WebServerInfo, "id" | "unit" | "binary">,
  hasSystemd: boolean
): ServiceCommand[] {
  const reloads: ServiceCommand[] = [];
  const restarts: ServiceCommand[] = [];
  if (hasSystemd) {
    reloads.push({ bin: "systemctl", args: ["reload", ws.unit], note: `systemctl reload ${ws.unit}` });
    restarts.push({
      bin: "systemctl",
      args: ["restart", ws.unit],
      note: `systemctl restart ${ws.unit}`,
      restart: true,
    });
  }
  reloads.push({ bin: "service", args: [ws.unit, "reload"], note: `service ${ws.unit} reload` });
  if (ws.id === "nginx" && ws.binary) {
    reloads.push({ bin: ws.binary, args: ["-s", "reload"], note: `${ws.binary} -s reload` });
  }
  return [...reloads, ...restarts];
}

/** Reload one server, returning a sentence rather than throwing. */
function reloadOne(ws: WebServerInfo): ServiceStep {
  const notes: string[] = [];
  for (const attempt of reloadPlan(ws, systemd())) {
    const res = run(attempt.bin, attempt.args);
    if (res.ok) {
      return {
        service: ws.label,
        ok: true,
        detail: attempt.restart
          ? `restarted (${attempt.note}) — a reload was not available, so connections were briefly dropped`
          : `reloaded (${attempt.note})`,
      };
    }
    notes.push(`${attempt.note}: ${res.out.split("\n").slice(-2).join(" ").slice(0, 200)}`);
  }
  return {
    service: ws.label,
    ok: false,
    detail: `could not be reloaded — ${notes.join("; ")}`,
  };
}

/**
 * Reload every reverse proxy in front of the panel. Safe to call on its own: a
 * reload re-reads the certificate and site config without interrupting traffic.
 *
 * The returned steps are always non-empty — "nothing to reload" is itself an
 * answer worth showing, so a panel with no web server does not look broken.
 */
export function reloadWebServers(): ServiceStep[] {
  const servers = activeWebServers();
  if (servers.length === 0) {
    // "Nothing to reload" is only reassuring when nothing is *supposed* to be in
    // front of the panel. An installed-but-stopped nginx is a different answer:
    // it is the web server that would serve 443, so the operator is told the site
    // is written and the service is not running, rather than that all is well.
    const stopped = detectWebServers().filter((ws) => ws.installed);
    return [
      {
        service: "web server",
        ok: true,
        detail:
          stopped.length > 0
            ? `${stopped.map((ws) => ws.label).join(", ")} is installed on this host but not running — nothing is in front of the panel, so there is nothing to reload. Start it if you meant to serve through it; otherwise the panel's own ports (Panel ports includes 443 for https) are what answer.`
            : "No nginx, Caddy or Apache is running here — the panel serves directly, so there is nothing to reload.",
      },
    ];
  }
  return servers.map(reloadOne);
}

/** One sentence summarising what a set of steps did. */
export function serviceStepsMessage(steps: ServiceStep[]): string {
  const failed = steps.filter((s) => !s.ok);
  if (failed.length === 0) return "Certificate applied — the services that serve it have been reloaded.";
  return `Some services did not reload: ${failed.map((s) => s.service).join(", ")}. The certificate itself is installed; see the details below.`;
}

/**
 * The stations that are on air right now — the ones a certificate renewal has
 * not reached yet.
 *
 * This product's Let's Encrypt certificate has two consumers: the reverse proxy
 * in front of the panel (fixed by a reload) and **Icecast's own HTTPS listener**,
 * which reads `current.pem` once, when the station starts. So a live station keeps
 * serving the certificate it was started with, however many renewals happen
 * underneath it — which is exactly the state the SSL page has to make visible,
 * because the fix is a restart rather than a reload.
 */
export async function onAirStations(): Promise<{ count: number; names: string[] }> {
  const rows = await db()
    .select({ name: stations.name })
    .from(stations)
    .where(eq(stations.status, "running"));
  return { count: rows.length, names: rows.map((r) => r.name) };
}

/**
 * The explicit admin action: reload the web server **and** restart the stations
 * that are on air, so a renewed certificate is used everywhere immediately.
 *
 * The restart is the part that is not automatic — Icecast reads `current.pem`
 * once, at station start, so a renewal needs a restart, and a restart cuts
 * listeners for a few seconds. That is the operator's call, not a scheduler's.
 */
export async function applyCertificateToServices(): Promise<{ steps: ServiceStep[]; message: string }> {
  // 1. Make sure the reverse proxy's site config actually names the
  //    certificate. Without this a reload re-reads a config that never
  //    mentioned it — the failure that made an issued certificate look like it
  //    had not taken effect at all.
  const steps: ServiceStep[] = [];
  try {
    steps.push(await syncNginxSite());
  } catch (err) {
    steps.push({ service: "nginx site", ok: false, detail: `could not be written — ${(err as Error).message}` });
  }
  // 2. The panel's own HTTPS, when its ports choice includes 443: the listener
  //    there is the panel's, so a new certificate has to reach it (it swaps the
  //    pair on the running socket) — or come up, if it was waiting for one.
  try {
    steps.push(await reloadPanelTls());
  } catch (err) {
    steps.push({ service: "panel HTTPS", ok: false, detail: `could not be applied — ${(err as Error).message}` });
  }
  // 3. Reload whatever is in front of the panel so it re-reads both.
  steps.push(...reloadWebServers());
  try {
    const engines = await restartRunningEngines();
    const detail =
      engines.restarted === 0 && engines.failed.length === 0
        ? "No station is on air — nothing to restart."
        : `${engines.restarted} station${engines.restarted === 1 ? "" : "s"} restarted${
            engines.failed.length > 0 ? `; ${engines.failed.join("; ")}` : ""
          }.`;
    steps.push({ service: "stations", ok: engines.failed.length === 0, detail });
  } catch (err) {
    steps.push({
      service: "stations",
      ok: false,
      detail: `could not be restarted — ${(err as Error).message}`,
    });
  }
  return { steps, message: serviceStepsMessage(steps) };
}
