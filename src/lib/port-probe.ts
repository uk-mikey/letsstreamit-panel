/**
 * The measured half of the port check: what is really listening on this host, and
 * what its firewall really allows.
 *
 * Three probes, each answering a question the others cannot:
 *
 *   - **a TCP connect to `127.0.0.1:<port>`** — is the port answering on this
 *     machine at all? The panel binds `0.0.0.0`, so a loopback connect is the same
 *     listener a visitor would reach, minus anything in between.
 *   - **a bounded sweep of the station range** — are the ports stations will be
 *     allocated still free? A port another service already holds is not an error
 *     (the panel skips it), but an operator wants to know.
 *   - **`ufw status` / `firewall-cmd`** — does the host firewall let anything in?
 *     Parsed by the pure half (src/lib/port-check.ts) so the reading of those
 *     outputs is asserted in a test rather than trusted.
 *
 * One thing deliberately *not* here: probing from outside. A server cannot see its
 * own provider's security group, so the wizard asks the operator's browser instead
 * and says which half of the answer came from where.
 *
 * Server-only (`node:net`, `node:child_process`). The panel's own listener state
 * and the FTP/RTMP ports come from the modules that own them, never re-derived.
 */

import { execFileSync } from "node:child_process";
import net from "node:net";
import { ftpStatus } from "./ftp";
import { panelCertificate, panelPortsReport, type PanelPortsReport } from "./panel-listener";
import { isTlsPort, normalizePanelPortChoice, resolvePanelPorts, type PanelPortChoice } from "./panel-ports";
import {
  buildPortChecks,
  parseFirewalld,
  parseUfwStatus,
  summarisePortChecks,
  type FirewallState,
  type PortCheckInput,
  type PortCheckRow,
  type PortCheckSummary,
} from "./port-check";
import { getPortRange, getSetting } from "./settings";
import {
  NGINX_RTMP_PORT,
  RED5_FREE_RTMP_PORT,
  RED5_RTMP_PORT,
  RTMP_PORT,
  SRS_RTMP_PORT,
} from "./video";

/** How many ports of a range are probed before the sweep stops. */
export const SWEEP_CAP = 512;

/** A connect to a *refused* port answers instantly; this only covers a filtered one. */
const CONNECT_TIMEOUT_MS = 700;

/**
 * Is something answering on `port` on this machine?
 *
 * A refused connection (`ECONNREFUSED`) is a fast, certain "no"; a timeout is the
 * slow, ambiguous one (a packet filter that drops rather than rejects), and after
 * `CONNECT_TIMEOUT_MS` it is reported as not listening, which is what an operator
 * sees from a browser too.
 */
export function probeListening(port: number, host = "127.0.0.1"): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    let settled = false;
    const done = (listening: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(listening);
    };
    socket.setTimeout(CONNECT_TIMEOUT_MS, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

/**
 * Sweep a port range for ports something else already holds.
 *
 * Bounded twice on purpose: at most `SWEEP_CAP` ports are probed (a 1024–65535
 * range would otherwise be 64,000 connects) and at most `concurrency` are in
 * flight, so a setup page in a browser cannot turn this host into a load
 * generator. `capped` says whether the whole range was covered, and the row's
 * sentence says which it was.
 */
export async function sweepPorts(
  min: number,
  max: number,
  options: { cap?: number; concurrency?: number } = {}
): Promise<{ probed: number; busy: number[]; capped: boolean }> {
  const cap = Math.max(1, Math.floor(options.cap ?? SWEEP_CAP));
  const concurrency = Math.max(1, Math.floor(options.concurrency ?? 64));
  const from = Math.max(1, Math.floor(min));
  const to = Math.min(65535, Math.floor(max));
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return { probed: 0, busy: [], capped: false };

  const total = to - from + 1;
  const ports: number[] = [];
  for (let port = from; port <= to && ports.length < cap; port++) ports.push(port);
  const capped = total > ports.length;

  const busy: number[] = [];
  for (let i = 0; i < ports.length; i += concurrency) {
    const batch = ports.slice(i, i + concurrency);
    const results = await Promise.all(batch.map((port) => probeListening(port)));
    batch.forEach((port, index) => {
      if (results[index]) busy.push(port);
    });
  }
  return { probed: ports.length, busy, capped };
}

/** Run a command and return its output, or null when it cannot be run. */
function run(bin: string, args: string[], timeoutMs = 5_000): string | null {
  try {
    return String(execFileSync(bin, args, { timeout: timeoutMs, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
  } catch (err) {
    // A command that exists and fails (not root, not running) is still evidence;
    // its output is used when there is any. A missing binary yields "".
    const e = err as { stdout?: string; code?: string };
    if (e.code === "ENOENT") return null;
    return e.stdout ?? "";
  }
}

/**
 * This host's firewall, as far as it can be read from inside the panel.
 *
 * ufw is preferred when it is *active*: a host that has ufw installed but
 * disabled and firewalld running is firewalld's host. When neither filters
 * anything, that is reported as "none" rather than as a pass — the provider's
 * security group is then the only thing between the panel and the internet, and
 * the wizard says so.
 */
export function firewallState(): FirewallState {
  const ufwOutput = run("ufw", ["status"]);
  if (ufwOutput !== null) {
    const parsed = parseUfwStatus(ufwOutput);
    if (parsed.active) {
      return { kind: "ufw", allowed: parsed.allowed, ranges: parsed.ranges, source: "ufw status" };
    }
  }

  const state = run("firewall-cmd", ["--state"]);
  if (state !== null && /running/i.test(state)) {
    const ports = run("firewall-cmd", ["--list-ports"]) ?? "";
    const services = run("firewall-cmd", ["--list-services"]) ?? "";
    const parsed = parseFirewalld({ ports, services, running: true });
    return {
      kind: "firewalld",
      allowed: parsed.allowed,
      ranges: parsed.ranges,
      source: "firewall-cmd --list-ports --list-services",
    };
  }

  // Neither is filtering this host. Two different readings, and they must not be
  // confused: no ufw/firewall-cmd on the machine at all means nothing filters it
  // ("none" — the provider's security group is the whole answer), while a binary
  // that is there but answered nothing at all (a non-root `ufw status`, a broken
  // install) is a firewall that could not be read, which is not the same claim.
  const present = ufwOutput !== null || state !== null;
  const answered = (ufwOutput ?? "").trim() !== "" || (state ?? "").trim() !== "";
  return {
    kind: !present || answered ? "none" : "unreadable",
    allowed: [],
    ranges: [],
    source: present ? "ufw status / firewall-cmd --state" : "",
  };
}

export type InstallPortsReport = {
  /** The choice this report was measured against. */
  choice: PanelPortChoice;
  checkedAt: string;
  rows: PortCheckRow[];
  summary: PortCheckSummary;
  firewall: FirewallState;
  /** The ports the panel should answer on, and which of them listen right now. */
  panel: { ports: number[]; listening: number[] };
  stations: { min: number; max: number; probed: number; busy: number[]; capped: boolean };
  ftp: { enabled: boolean; port: number; passiveMin: number; passiveMax: number; listening: boolean } | null;
  video: Array<{ port: number; label: string; listening: boolean }>;
  /** The panel's own listener state, for the wizard's port rows. */
  listeners: PanelPortsReport;
};

/**
 * The whole check, for a choice the wizard passes in (so the operator can see what
 * the option they have not saved yet would look like) or for the choice this
 * install has.
 *
 * Nothing is applied and nothing is written: this is a measurement. The one thing
 * it reads is the panel listener's own report — which is what says *why* an extra
 * port is not open (no privilege, or something else holding it) rather than just
 * that it is not.
 */
export async function checkInstallPorts(choice?: unknown): Promise<InstallPortsReport> {
  const listeners = panelPortsReport();
  const saved = await getSetting("panel_ports");
  const resolved = resolvePanelPorts({
    choice: choice === undefined || choice === null || choice === "" ? saved : choice,
    internalPort: listeners.internalPort,
  });

  const listening = await Promise.all(resolved.desired.map((port) => probeListening(port)));
  // Only a port the panel could not get for a reason of its own is a failure. A
  // port another service holds is a fact about the host, not a fault (a proxy in
  // front of the panel is a normal deployment), so it is not handed to the rows
  // as a "why this is not open" sentence.
  const failureFor = (port: number): string | undefined =>
    listeners.extra.find((one) => one.port === port && one.state !== "listening" && one.state !== "elsewhere")
      ?.detail;

  const range = await getPortRange();
  const stations = { min: range.min, max: range.max, ...(await sweepPorts(range.min, range.max)) };

  const ftpEnabled = (await getSetting("ftp_enabled")) === "1";
  const ftpPort = Number(await getSetting("ftp_port")) || 2121;
  const ftpPassiveMin = Number(await getSetting("ftp_passive_min")) || 21100;
  const ftpPassiveMax = Number(await getSetting("ftp_passive_max")) || 21110;
  const ftp = {
    enabled: ftpEnabled,
    port: ftpPort,
    passiveMin: ftpPassiveMin,
    passiveMax: ftpPassiveMax,
    listening: ftpEnabled && (ftpStatus().running || (await probeListening(ftpPort))),
  };

  // Every video ingest has a public RTMP port, and a host with several
  // installed needs all of them open. The labels are what the port rows say, so
  // MediaMTX's 1935, SRS's 1936, Red5 Pro's 1937, Red5 Free's 1939 and
  // nginx's 1938 cannot be mistaken for each other.
  const video = await Promise.all([
    { port: RTMP_PORT, label: "MediaMTX RTMP", listening: await probeListening(RTMP_PORT) },
    { port: SRS_RTMP_PORT, label: "SRS RTMP", listening: await probeListening(SRS_RTMP_PORT) },
    { port: RED5_RTMP_PORT, label: "Red5 Pro RTMP", listening: await probeListening(RED5_RTMP_PORT) },
    { port: RED5_FREE_RTMP_PORT, label: "Red5 Free RTMP", listening: await probeListening(RED5_FREE_RTMP_PORT) },
    { port: NGINX_RTMP_PORT, label: "NGINX RTMP", listening: await probeListening(NGINX_RTMP_PORT) },
  ]);
  const firewall = firewallState();

  const input: PortCheckInput = {
    panel: resolved.desired.map((port, index) => ({
      port,
      internal: port === resolved.internalPort,
      listening: listening[index],
      // 443 is the panel's own https: without a certificate there is nothing to
      // serve, and the row has to say that rather than "someone else has it".
      ...(isTlsPort(port) ? { certificate: panelCertificate().ok } : {}),
      ...(failureFor(port) ? { failure: failureFor(port) } : {}),
    })),
    stations: { min: range.min, max: range.max, probed: stations.probed, busy: stations.busy, capped: stations.capped },
    ftp,
    video,
    firewall,
  };

  const rows = buildPortChecks(input);
  return {
    choice: normalizePanelPortChoice(resolved.choice),
    checkedAt: new Date().toISOString(),
    rows,
    summary: summarisePortChecks(rows),
    firewall,
    panel: { ports: resolved.desired, listening: resolved.desired.filter((_, index) => listening[index]) },
    stations,
    ftp,
    video,
    listeners,
  };
}
