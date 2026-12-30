/**
 * "Are the ports this install needs actually open?" — the answer the setup wizard
 * shows.
 *
 * A fresh install has four ways to be unreachable while looking perfectly healthy
 * on screen, and each one is a different fix:
 *
 *   - **the host firewall** (ufw, firewalld) is not allowing the port;
 *   - **the provider's security group** is not allowing it — invisible from the
 *     server, which is why the wizard also probes from the operator's own browser
 *     and says plainly which half it could test;
 *   - **somebody else already has the port** (nginx on 80, another radio panel on
 *     the station range);
 *   - **nothing is listening yet** (the video ingest only starts with a station).
 *
 * Several checks answer for the install: the panel's own port, the extra port
 * the panel can serve itself (80 — see src/lib/panel-ports.ts), the station port
 * range, FTP (control + passive), and the live-video ingests (MediaMTX, SRS,
 * Red5 Free, Red5 Pro and NGINX RTMP), each on its own RTMP port.
 *
 * Pure on purpose — no `node:net`, no `child_process`, no clock — so the wording,
 * the parsing of `ufw status` / `firewall-cmd` and the verdict for each
 * combination are asserted in `scripts/verify-port-check.ts` rather than trusted,
 * and so the browser can fold its own probe results in (`applyBrowserResults`)
 * without another round trip to the server.
 */

// Which port is the panel's own https (443 today). Shared with the listener that
// binds it, so the row, the wording and the probe all read one rule.
import { isTlsPort } from "./panel-ports";

/* ------------------------------------------------------------------ firewall */

export type FirewallKind = "ufw" | "firewalld" | "none" | "unreadable";

export type FirewallState = {
  kind: FirewallKind;
  /** Individual TCP ports allowed inbound. */
  allowed: number[];
  /** Ranges allowed inbound, as `[from, to]`. */
  ranges: Array<[number, number]>;
  /** The command this came from, e.g. `ufw status`. */
  source: string;
};

/** What the firewall says about one port. */
export type FirewallVerdict = "allowed" | "blocked" | "unknown" | "no-firewall";

/** The ports a firewalld *service* opens, for the two that matter here. */
const FIREWALLD_SERVICES: Record<string, number> = { http: 80, https: 443 };

/**
 * `ufw status` — the lines that name a TCP port and say ALLOW.
 *
 * Shaped like:
 *
 *     3000/tcp                 ALLOW       Anywhere
 *     8000:8999/tcp            ALLOW       Anywhere
 *     Anywhere on eth0         ALLOW FWD   Anywhere
 *     1935/tcp (v6)            ALLOW       Anywhere (v6)
 *
 * Anything that merely names a port without ALLOW (a DENY line, or the header) is
 * not a permission, so it is ignored rather than guessed at. So is a *forwarding*
 * rule (`ALLOW FWD`), which is about traffic passing through this host and not
 * about anything reaching a listener on it.
 */
export function parseUfwStatus(output: string): {
  active: boolean;
  allowed: number[];
  ranges: Array<[number, number]>;
} {
  const allowed: number[] = [];
  const ranges: Array<[number, number]> = [];
  const active = /^Status:\s*active\b/im.test(output);
  for (const line of output.split("\n")) {
    const match = /^\s*(\d+)(?::(\d+))?\/tcp(?:\s+\(v6\))?\s+ALLOW\b(?!\s+FWD)/i.exec(line);
    if (!match) continue;
    const from = Number(match[1]);
    if (match[2]) ranges.push([from, Number(match[2])]);
    else allowed.push(from);
  }
  return { active, allowed, ranges };
}

/**
 * `firewall-cmd --list-ports` + `--list-services`.
 *
 * Ports read `3000/tcp 8000-8999/tcp`; services are names, and only the two that
 * mean a web port are translated (a service like `ssh` is not a port this panel
 * cares about). `running` comes from `firewall-cmd --state`.
 */
export function parseFirewalld(input: {
  ports: string;
  services: string;
  running: boolean;
}): { running: boolean; allowed: number[]; ranges: Array<[number, number]> } {
  const allowed: number[] = [];
  const ranges: Array<[number, number]> = [];
  for (const match of input.ports.matchAll(/(\d+)(?:-(\d+))?\/tcp/g)) {
    const from = Number(match[1]);
    if (match[2]) ranges.push([from, Number(match[2])]);
    else allowed.push(from);
  }
  for (const name of input.services.split(/\s+/)) {
    const port = FIREWALLD_SERVICES[name.trim().toLowerCase()];
    if (port !== undefined && !allowed.includes(port)) allowed.push(port);
  }
  return { running: input.running, allowed, ranges };
}

/** Whether the firewall would let an inbound connection reach `port`. */
export function firewallAllows(firewall: FirewallState, port: number): FirewallVerdict {
  if (firewall.kind === "unreadable") return "unknown";
  if (firewall.kind === "none") return "no-firewall";
  if (firewall.allowed.includes(port)) return "allowed";
  return firewall.ranges.some(([from, to]) => port >= from && port <= to) ? "allowed" : "blocked";
}

/** The firewall, named the way an operator meets it. */
export function firewallLabel(firewall: FirewallState): string {
  switch (firewall.kind) {
    case "ufw":
      return "ufw";
    case "firewalld":
      return "firewalld";
    case "none":
      return "no host firewall detected";
    case "unreadable":
      return "the host firewall could not be read";
  }
}

/**
 * What to do about a port the firewall does not allow — the exact command for the
 * firewall that is really there, or the honest answer when none could be read (or
 * none is running, which leaves the provider's security group as the only thing
 * that could still be blocking).
 */
export function firewallFix(firewall: FirewallState, port: number): string {
  switch (firewall.kind) {
    case "ufw":
      return `Allow it: sudo ufw allow ${port}/tcp`;
    case "firewalld":
      return `Allow it: sudo firewall-cmd --permanent --add-port=${port}/tcp && sudo firewall-cmd --reload`;
    case "none":
    case "unreadable":
      return `If nothing outside this machine can reach port ${port}, allow ${port}/tcp in your provider's firewall / security group.`;
  }
}

/**
 * The same, for a *range* of ports — which is what the station row needs and
 * what the per-port sentence cannot express: ufw writes a range with a colon
 * (`8000:8999/tcp`), firewalld with a dash (`8000-8999/tcp`), so a fix that just
 * pasted one port in would be a command that opens the wrong thing.
 */
export function firewallRangeFix(kind: FirewallKind, min: number, max: number): string {
  switch (kind) {
    case "ufw":
      return `Allow it: sudo ufw allow ${min}:${max}/tcp`;
    case "firewalld":
      return `Allow it: sudo firewall-cmd --permanent --add-port=${min}-${max}/tcp && sudo firewall-cmd --reload`;
    case "none":
    case "unreadable":
      return `If nothing outside this machine can reach ports ${min}–${max}, allow them in your provider's firewall / security group.`;
  }
}

/* ---------------------------------------------------------------------- rows */

export type PortCheckState = "open" | "blocked" | "taken" | "closed" | "off";

/**
 * A probe the operator's own browser can make of a port: something answered.
 *
 * `mapped`: the page itself is answering on another port (a reverse proxy, or a
 * Docker port mapping such as `80:3000`), so the panel's internal port is not the
 * address this browser uses and must not be reported as blocked.
 */
export type BrowserProbe = "reachable" | "unreachable" | "untested" | "mapped";

export type PortCheckFacts =
  | {
      kind: "panel";
      port: number;
      internal: boolean;
      listening: boolean;
      tls?: boolean;
      /** TLS port only: whether there is a certificate to serve at all. */
      certificate?: boolean;
      failure?: string;
    }
  | {
      kind: "stations";
      min: number;
      max: number;
      probed: number;
      busy: number[];
      capped: boolean;
    }
  | {
      kind: "ftp";
      enabled: boolean;
      port: number;
      passiveMin: number;
      passiveMax: number;
      listening: boolean;
      /** The passive ports the host firewall refuses (bounded — see below). */
      passiveBlocked: number[];
      /** True when the passive range was longer than the reading went. */
      passiveCapped: boolean;
    }
  | { kind: "video"; port: number; label?: string; listening: boolean };

/**
 * How many ports of a passive range are checked before the reading stops. A
 * passive range is a handful of ports on any real install (21100–21110 by
 * default); the cap is there so a range typed in as `1-65535` cannot make one
 * page load walk 65,000 ports.
 */
export const FTP_PASSIVE_SCAN_CAP = 256;

/**
 * The passive ports this host's firewall would refuse, and whether the scan
 * stopped before the end of the range.
 *
 * Worth doing per port rather than in one verdict, because a range rule and a
 * per-port rule are both common (`ufw allow 21100:21110/tcp`, or one rule per
 * port) and an operator needs to know how much of the range is really open — an
 * FTP data connection is made on whichever passive port the server picks.
 */
export function passivePortsBlocked(
  firewall: FirewallState,
  min: number,
  max: number
): { blocked: number[]; capped: boolean } {
  const from = Math.max(1, Math.floor(min));
  const to = Math.min(65535, Math.floor(max));
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return { blocked: [], capped: false };
  const blocked: number[] = [];
  let scanned = 0;
  for (let port = from; port <= to && scanned < FTP_PASSIVE_SCAN_CAP; port += 1, scanned += 1) {
    if (firewallAllows(firewall, port) === "blocked") blocked.push(port);
  }
  return { blocked, capped: to - from + 1 > scanned };
}

export type PortCheckRow = {
  id: string;
  /** What the row is about, e.g. "Stations". */
  label: string;
  /** How the ports read, e.g. `8000–8999`. */
  ports: string;
  /** The browser probes that mean something for this row (empty when they do not). */
  browserPorts: number[];
  state: PortCheckState;
  /** One sentence saying what was found. */
  detail: string;
  /** One sentence saying what to do about it ("" when there is nothing to do). */
  fix: string;
  facts: PortCheckFacts;
  firewall: FirewallVerdict;
  /** The firewall, named for a sentence ("ufw", "no host firewall detected"). */
  firewallLabel: string;
  /** The firewall's own fix sentence, kept so a re-derivation need not re-read it. */
  firewallFix: string;
  /** Which firewall that sentence was written for, so a range can be too. */
  firewallKind: FirewallKind;
};

/** What a row is derived from: its facts and the firewall's verdict on it. */
type PortCheckRowSeed = Pick<
  PortCheckRow,
  "facts" | "browserPorts" | "firewall" | "firewallLabel" | "firewallFix" | "firewallKind"
>;

export type PortCheckInput = {
  /** The ports the panel should answer on: the process's own, plus any extra. */
  panel: Array<{ port: number; internal: boolean; listening: boolean; certificate?: boolean; failure?: string }>;
  stations: { min: number; max: number; probed: number; busy: number[]; capped: boolean };
  ftp: { enabled: boolean; port: number; passiveMin: number; passiveMax: number; listening: boolean } | null;
  video: Array<{ port: number; label: string; listening: boolean }>;
  firewall: FirewallState;
};

/** A range as an operator reads it: `8000–8999`, or just `3000`. */
export function portsRangeLabel(ports: number[]): string {
  if (ports.length === 0) return "";
  if (ports.length === 1) return String(ports[0]);
  const sorted = [...ports].sort((a, b) => a - b);
  return `${sorted[0]}–${sorted[sorted.length - 1]}`;
}

/** The verdict a browser probe gave for a row, most pessimistic first. */
function browserVerdict(browserPorts: number[], probes: Record<number, BrowserProbe>): BrowserProbe {
  const results = browserPorts.map((port) => probes[port] ?? "untested");
  if (results.includes("unreachable")) return "unreachable";
  if (results.includes("mapped")) return "mapped";
  if (results.includes("reachable")) return "reachable";
  return "untested";
}

/**
 * The state, the sentence and the fix for one row, from its facts and the two
 * probes. One function so the first render and a re-render after the browser has
 * answered cannot disagree about the same facts.
 */
function derive(
  seed: PortCheckRowSeed,
  probes: Record<number, BrowserProbe>
): { state: PortCheckState; detail: string; fix: string } {
  const browser = browserVerdict(seed.browserPorts, probes);
  const fw = seed.firewall;
  const row = seed;

  // A port the firewall refuses cannot be reached however healthy everything else
  // looks, so that is checked first for every row (except the station range, which
  // is judged later against its own ports).
  const blockedByFirewall = fw === "blocked";

  switch (row.facts.kind) {
    case "panel": {
      const { port, internal, listening, failure, tls, certificate } = row.facts;
      // A TLS port is the panel's own https: the certificate is the reason it is
      // up or down, so the sentences name https and the certificate rather than
      // talking about a plain-HTTP port (src/lib/panel-ports.ts).
      const what = internal ? `The panel's own port ${port}` : tls ? `Port ${port} (https)` : `Port ${port}`;
      if (listening && browser === "reachable") {
        return {
          state: "open",
          detail: tls
            ? `${what} is serving https with the certificate issued in Admin → SSL, and this browser reached it.`
            : `${what} is listening, and this browser reached it.`,
          fix: fw === "no-firewall" || fw === "allowed" ? "" : row.firewallFix,
        };
      }
      if (blockedByFirewall) {
        return {
          state: "blocked",
          detail: `${what} is not allowed through the host firewall, so nothing outside this machine can reach it.`,
          fix: row.firewallFix,
        };
      }
      if (listening && browser === "mapped") {
        return {
          state: "open",
          detail: `${what} is listening on this machine, and this browser reaches the panel on another port (a reverse proxy or a Docker port mapping).`,
          fix: "",
        };
      }
      if (listening && browser === "unreachable") {
        return {
          state: "blocked",
          detail: `${what} is listening on this machine, but this browser could not reach it — something in between is refusing the connection (the host firewall or your provider's security group).`,
          fix: `Allow ${port}/tcp at your provider (security group / firewall), then check again from this browser.`,
        };
      }
      if (listening) {
        // Either the browser probe has not answered yet (the rows render first),
        // or this page cannot make it at all — an https page may not fetch a
        // plain-HTTP port, which is what port 443 exists to avoid. Both read as
        // the same honest sentence.
        return {
          state: "open",
          detail: tls
            ? `${what} is listening on this machine and serves the certificate issued in Admin → SSL. An https port cannot be probed from an http page (and vice versa), so the browser half of the answer may be missing here.`
            : `${what} is listening on this machine. A plain-HTTP port cannot be probed from an https page, so the browser half of the answer may be missing here.`,
          fix: "",
        };
      }
      if (browser === "reachable") {
        return {
          state: "taken",
          detail: `Something is answering on ${port}, but it is not this panel — another service already has the port.`,
          fix: tls
            ? `Stop whatever holds ${port} (nginx and Apache are the usual ones), then choose the ports again — or keep serving through that proxy instead of the panel's own https.`
            : `Stop whatever holds ${port} (nginx and Apache are the usual ones), then choose the ports again.`,
        };
      }
      if (failure) {
        // A TLS port with no certificate is not "taken": nothing holds it, and
        // the remedy is issuing one — telling an operator to free a port that is
        // already free sent them looking for a service that was never there.
        if (tls && certificate === false) {
          return {
            state: "closed",
            detail: failure,
            fix: "Issue a certificate in Admin → SSL — the panel serves https on this port itself once it has one.",
          };
        }
        return { state: "taken", detail: failure, fix: `Free port ${port}, then choose the ports again in Admin → Server settings.` };
      }
      return {
        state: "closed",
        detail: tls
          ? `${what} is not open yet — the panel serves https here as soon as it has a certificate: issue one in Admin → SSL.`
          : `${what} is not open yet — running setup starts a listener on it.`,
        fix: "",
      };
    }

    case "stations": {
      const { min, max, probed, busy, capped } = row.facts;
      const range = `${min}–${max}`;
      const checked = capped ? `The first ${probed} of ${max - min + 1}` : `All ${probed}`;
      if (busy.length > 0) {
        const shown = busy.slice(0, 5).join(", ");
        return {
          state: "taken",
          detail: `${busy.length} of the ports checked in ${range} are already in use (${shown}${busy.length > 5 ? ", …" : ""}). New stations skip a busy port, so this is worth knowing rather than a fault.`,
          fix: "Move the other service off this range, or set a different station range in Admin → Server settings.",
        };
      }
      if (blockedByFirewall) {
        return {
          state: "blocked",
          detail: `The station range ${range} is not allowed through the host firewall, so listeners could not reach a stream.`,
          fix: firewallRangeFix(row.firewallKind, min, max),
        };
      }
      return {
        state: "open",
        detail: `${checked} ports in ${range} are free, so a new station can be given one of them.`,
        fix: "",
      };
    }

    case "ftp": {
      const { enabled, port, passiveMin, passiveMax, listening, passiveBlocked, passiveCapped } = row.facts;
      if (!enabled) {
        return {
          state: "off",
          detail: `FTP uploads are off, so nothing is listening on ${port} and the port is not opened.`,
          fix: "Turn FTP on in Admin → Server settings if DJs upload with FileZilla.",
        };
      }
      if (blockedByFirewall) {
        return {
          state: "blocked",
          detail: `FTP is on, but ${port}/tcp is not allowed through the host firewall.`,
          fix: row.firewallFix,
        };
      }
      if (!listening) {
        return {
          state: "closed",
          detail: `FTP is on, but nothing is listening on ${port} — the listener starts with the panel (Admin → Server settings shows its state).`,
          fix: "",
        };
      }
      // The control port is open, but a transfer is made on a passive port — so a
      // passive range the firewall does not allow is the difference between
      // "connects" and "uploads work", and it is said here rather than left for a
      // FileZilla error later.
      const passiveNote =
        passiveBlocked.length === 0
          ? ""
          : `${passiveCapped ? "At least " : ""}${passiveBlocked.length} of the passive ports ${
              passiveCapped ? `from ${passiveBlocked[0]} up` : `${passiveMin}–${passiveMax}`
            } are not allowed through the host firewall, so a transfer that lands on one of them would stall: ${firewallRangeFix(row.firewallKind, passiveMin, passiveMax)}`;
      return {
        state: "open",
        detail: `FTP is listening on ${port}, with passive data ports ${passiveMin}–${passiveMax} for the transfers themselves.${passiveNote ? ` ${passiveNote.split(": ")[0]}.` : ""}`,
        fix: passiveNote,
      };
    }

    case "video": {
      const { port, label, listening } = row.facts;
      const what = label || "The live-video ingest";
      if (blockedByFirewall) {
        return {
          state: "blocked",
          detail: `${what} port ${port} is not allowed through the host firewall, so DJs could not publish from OBS.`,
          fix: row.firewallFix,
        };
      }
      if (!listening) {
        return {
          state: "closed",
          detail: `Nothing is listening on ${port} yet — ${what.toLowerCase()} starts when a video station that uses it goes live.`,
          fix: "",
        };
      }
      return {
        state: "open",
        detail: `${what} is listening on ${port} (RTMP from OBS).`,
        fix: "",
      };
    }
  }
}

/** A row, built from its facts and the firewall's verdict on the port it names. */
function row(
  input: PortCheckInput,
  id: string,
  label: string,
  ports: string,
  browserPorts: number[],
  facts: PortCheckFacts,
  firewallPort: number
): PortCheckRow {
  const seed: PortCheckRowSeed = {
    facts,
    browserPorts,        firewall: firewallAllows(input.firewall, firewallPort),
    firewallLabel: firewallLabel(input.firewall),
    firewallFix: firewallFix(input.firewall, firewallPort),
    firewallKind: input.firewall.kind,
  };
  return { id, label, ports, ...seed, ...derive(seed, {}) };
}

function panelRow(input: PortCheckInput, port: number): PortCheckRow {
  const probe = input.panel.find((one) => one.port === port) ?? { port, internal: false, listening: false };
  // 443 is the one panel port that is not plain HTTP, and the row has to say so:
  // an operator reading "Panel (extra port) 443 — blocked" would go looking at
  // their firewall, when the answer is usually the certificate.
  const tls = isTlsPort(port);
  return row(
    input,
    probe.internal ? `panel-${port}` : `panel-extra-${port}`,
    probe.internal ? "Panel" : tls ? "Panel (https)" : "Panel (extra port)",
    tls ? `${port} (https)` : String(port),
    [port],
    {
      kind: "panel",
      port,
      internal: probe.internal,
      listening: probe.listening,
      ...(tls ? { tls: true } : {}),
      ...(tls && probe.certificate !== undefined ? { certificate: probe.certificate } : {}),
      ...(probe.failure ? { failure: probe.failure } : {}),
    },
    port
  );
}

function stationsRow(input: PortCheckInput): PortCheckRow {
  // The range's firewall verdict is taken from its first port, which is also the
  // one the fix sentence names: a range rule (`8000:8999/tcp`) covers it, and a
  // per-port rule for one port of the range is not something an install wants.
  return row(
    input,
    "stations",
    "Stations",
    portsRangeLabel([input.stations.min, input.stations.max]),
    [],
    { kind: "stations", ...input.stations },
    input.stations.min
  );
}

function ftpRow(input: PortCheckInput): PortCheckRow | null {
  if (!input.ftp) return null;
  const passive = passivePortsBlocked(input.firewall, input.ftp.passiveMin, input.ftp.passiveMax);
  return row(
    input,
    "ftp",
    "FTP uploads",
    `${input.ftp.port} + ${input.ftp.passiveMin}–${input.ftp.passiveMax}`,
    [],
    {
      kind: "ftp",
      ...input.ftp,
      passiveBlocked: passive.blocked,
      passiveCapped: passive.capped,
    },
    input.ftp.port
  );
}

function videoRows(input: PortCheckInput): PortCheckRow[] {
  return input.video.map((one) =>
    row(
      input,
      `video-${one.port}`,
      one.label || "Live video",
      String(one.port),
      [],
      { kind: "video", ...one },
      one.port
    )
  );
}

/**
 * The rows the wizard shows, from a measured host.
 *
 * Order is the order an operator cares in: the panel first (that is the port they
 * are reading the page on), then what stations need, then the two optional
 * services.
 */
export function buildPortChecks(input: PortCheckInput): PortCheckRow[] {
  const rows: PortCheckRow[] = [
    ...input.panel.map((one) => panelRow(input, one.port)),
    stationsRow(input),
  ];
  const ftp = ftpRow(input);
  if (ftp) rows.push(ftp);
  rows.push(...videoRows(input));
  return rows;
}

/** Fold the browser's own probes into rows the server already built. */
export function applyBrowserResults(
  rows: PortCheckRow[],
  probes: Record<number, BrowserProbe>
): PortCheckRow[] {
  return rows.map((row) => ({
    ...row,
    ...derive(row, probes),
  }));
}

export type PortCheckSummary = {
  open: number;
  total: number;
  /** False while any port is blocked or has been taken by something else. */
  ok: boolean;
  /** One sentence an operator can act on. */
  sentence: string;
};

export function summarisePortChecks(rows: PortCheckRow[]): PortCheckSummary {
  const total = rows.length;
  const open = rows.filter((row) => row.state === "open").length;
  const blocked = rows.filter((row) => row.state === "blocked").length;
  const taken = rows.filter((row) => row.state === "taken").length;
  const closed = rows.filter((row) => row.state === "closed").length;
  const notable = total - open - rows.filter((row) => row.state === "off").length;

  if (total === 0) return { open: 0, total: 0, ok: true, sentence: "Nothing to check yet." };
  if (notable === 0) {
    return {
      open,
      total,
      ok: true,
      sentence: open === total ? `All ${total} checks are open.` : `${open} of ${total} checks are open.`,
    };
  }
  const parts: string[] = [];
  if (blocked > 0) parts.push(`${blocked} blocked by the firewall or the provider`);
  if (taken > 0) parts.push(`${taken} already used by something else`);
  if (closed > 0) parts.push(`${closed} with nothing listening yet`);
  return {
    open,
    total,
    ok: false,
    sentence: `${open} of ${total} checks are open — ${parts.join(", ")}.`,
  };
}

/** The badge wording for a state (the tone is the component's business). */
export const PORT_STATE_LABEL: Record<PortCheckState, string> = {
  open: "Open",
  blocked: "Blocked",
  taken: "In use",
  closed: "Nothing listening",
  off: "Off",
};

/** The tone a state reads as: ok, a warning, or a problem. */
export function portStateTone(state: PortCheckState): "ok" | "busy" | "critical" | "none" {
  switch (state) {
    case "open":
      return "ok";
    case "off":
      return "none";
    case "closed":
      return "busy";
    case "blocked":
    case "taken":
      return "critical";
  }
}
