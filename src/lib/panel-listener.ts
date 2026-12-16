/**
 * The listeners that put this panel on more than one port.
 *
 * Next binds exactly one port (`next start -p`), so "answer on port 80 as well"
 * cannot be a second `next` process: it is one small HTTP server per extra port
 * (see src/lib/panel-ports.ts for which ones a choice asks for) that forwards
 * every request to the panel process over loopback. Nothing is installed in
 * front of the panel and the panel's own port keeps working.
 *
 * Things this is careful about, because each one is a way a second port could
 * look fine and not be:
 *
 *   - **The `Host` header is passed through untouched.** The panel builds
 *     absolute URLs (stream links, OAuth callbacks, mail links) from the host a
 *     request arrived with, so a request for `http://radio.example.com/` must
 *     reach the app as that name — rewriting it to `127.0.0.1:3000` would hand
 *     every visitor links to a port they cannot reach.
 *   - **Responses are streamed, not buffered.** Live streams and the studio's
 *     server-sent events have to reach the browser as they are produced, so the
 *     upstream response is piped straight through.
 *   - **A port that cannot be bound is reported, never fatal.** Port 80 needs
 *     privileges, and something else may already hold it (nginx, Apache). Both
 *     are said in a sentence in the setup wizard and in Admin → System overview,
 *     with what to do about it, and the panel carries on serving its own port.
 *   - **Listeners are reconciled, not restarted.** Applying a choice closes the
 *     ports it no longer wants and keeps the ones already open, so switching
 *     between options does not drop a connection that is being served.
 *   - **One port is served over TLS.** Port 443 (`PANEL_TLS_PORTS`, see
 *     src/lib/panel-ports.ts) is the panel's own HTTPS: the same listener, behind
 *     an `https.createServer` with the certificate from Admin → SSL. It is why an
 *     install with no reverse proxy in front can answer on `https://` at all —
 *     before this, a certificate reached Icecast (streams) and nothing else, and
 *     the panel's own domain stayed http-only however many certificates were
 *     issued. A renewal swaps the certificate on the running listener
 *     (`setSecureContext`, no dropped connections); a certificate that does not
 *     exist yet is reported as the reason nothing is on 443, not as a crash.
 *
 * Started from `src/instrumentation.ts` on every boot and re-applied whenever
 * the choice changes (the setup wizard, Admin → Server settings) or an admin
 * reads the health route — the last of those is what picks a port up after the
 * service that was holding it went away.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import type { Duplex } from "node:stream";
import { certMeta, certTargets } from "./nginx";
import {
  DEFAULT_INTERNAL_PORT,
  isTlsPort,
  type PanelPortChoice,
  type ResolvedPanelPorts,
  privilegedPortNote,
  resolvePanelPorts,
} from "./panel-ports";
import { getSetting } from "./settings";

/** Where the proxied request goes: the panel itself, over loopback. */
const PANEL_HOST = "127.0.0.1";

/** The TCP interface every extra listener binds, like the panel's own `-H`. */
const BIND_HOST = "0.0.0.0";

/**
 * `elsewhere`: the port is up, but another process holds the socket (nginx in
 * front of the panel is the usual one). The panel is reachable on its own port
 * either way, so this is a fact about the host, not a fault — it used to be
 * reported as a failure with an instruction to stop the other service, which put a red warning on
 * the overview of a panel whose proxy was doing its job. The sentence now names
 * the holder and says the panel is on its own port, with no instruction attached.
 */
export type PanelListenerState = "listening" | "failed" | "stopped" | "elsewhere";

export type PanelListenerReport = {
  port: number;
  state: PanelListenerState;
  /** One sentence: what is on that port, or why nothing is. */
  detail: string;
  /** Requests this listener has forwarded since it was started. */
  requests: number;
};

export type PanelPortsReport = {
  choice: PanelPortChoice;
  /**
   * Whether this process may bind a privileged port — it is root, or it holds
   * CAP_NET_BIND_SERVICE. A screen that warns about port 80 on a panel which can
   * already bind it is a warning operators learn to ignore, so the choice of
   * whether to warn is made from this fact rather than from the choice alone.
   */
  privileged: boolean;
  /** The port this Next process itself binds. */
  internalPort: number;
  /** Every port the panel should answer on, the internal one included. */
  desired: number[];
  /** One entry per port that needs a listener of its own. */
  extra: PanelListenerReport[];
  /** The ports the panel is really reachable on right now. */
  answering: number[];
  /** True when every extra port asked for is up. */
  ok: boolean;
  /**
   * The panel's own https, in the same document as the ports: 443 is one of the
   * ports this choice asks for, so "is the domain answered over https" belongs
   * next to the list of ports rather than only on the SSL page.
   */
  tls: PanelTlsReport;
};

type Stats = { requests: number };
/** The certificate a TLS listener is serving with, so a renewal can be noticed. */
type ServingCertificate = { key: string; cert: string; domain: string };
type Entry = { server: http.Server | https.Server; stats: Stats; tls?: ServingCertificate };

type Store = {
  choice: PanelPortChoice;
  resolved: ResolvedPanelPorts;
  listeners: Map<number, Entry>;
  /** Ports that could not be bound, with the sentence explaining why. */
  failures: Map<number, string>;
  /**
   * Ports this panel is already answering on through something else — its own
   * previous process after a restart, or a reverse proxy in front. The port is
   * up and requests reach the panel; nothing was bound here, so there is no
   * listener to count requests on.
   */
  servedElsewhere: Map<number, string>;
  /**
   * Ports another process is serving, so the panel could not bind them. Kept
   * apart from `failures` because nothing has gone wrong: a reverse proxy may be
   * doing exactly what the operator set it up to do.
   */
  heldElsewhere: Map<number, string>;
};

/**
 * The panel's certificate, ready for `https.createServer` — or the sentence
 * saying why there is none.
 *
 * `current.pem` is the *combined* file Icecast needs (chain + key in one), so the
 * key blocks are stripped out of the chain text here: passing a certificate that
 * also contains the private key works with OpenSSL but is not something to rely
 * on for the listener a browser reaches.
 */
export function panelCertificate(now = Date.now()): { ok: true; key: string; cert: string; domain: string } | { ok: false; detail: string } {
  const meta = certMeta();
  if (!meta?.notAfter || Date.parse(meta.notAfter) <= now) {
    return {
      ok: false,
      detail:
        "no certificate is installed for this host (Admin → SSL issues one) — nothing can be served over https without it",
    };
  }
  const targets = certTargets();
  try {
    const key = fs.readFileSync(targets.key, "utf8");
    const cert = fs
      .readFileSync(targets.pem, "utf8")
      .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "")
      .trim();
    if (!key.includes("PRIVATE KEY") || !cert.includes("BEGIN CERTIFICATE")) {
      return { ok: false, detail: `the certificate files at ${targets.pem} are not usable as a TLS pair` };
    }
    return { ok: true, key, cert, domain: meta.domain ?? "_" };
  } catch (err) {
    return { ok: false, detail: `the certificate could not be read (${(err as Error).message})` };
  }
}

/**
 * One store per process, on `globalThis` so a development reload (which
 * re-evaluates modules) cannot leave an orphaned listener on a port that the
 * next evaluation then fails to bind.
 */
const globalForPanelPorts = globalThis as unknown as { __lsiPanelListeners?: Store | null };

/** The port this process was started on — `PORT`, else Next's own default. */
export function internalPanelPort(): number {
  const fromEnv = Math.floor(Number(process.env.PORT));
  return Number.isFinite(fromEnv) && fromEnv > 0 && fromEnv < 65536 ? fromEnv : DEFAULT_INTERNAL_PORT;
}

function store(): Store {
  if (!globalForPanelPorts.__lsiPanelListeners) {
    const resolved = resolvePanelPorts({ internalPort: internalPanelPort() });
    globalForPanelPorts.__lsiPanelListeners = {
      choice: resolved.choice,
      resolved,
      listeners: new Map(),
      failures: new Map(),
      servedElsewhere: new Map(),
      heldElsewhere: new Map(),
    };
  }
  return globalForPanelPorts.__lsiPanelListeners;
}

/* --------------------------------------------------------------- forwarding */

/**
 * The headers to send upstream: as received, minus the hop-by-hop ones.
 *
 * `connection`, `keep-alive`, `te`, `trailer`, `transfer-encoding` and the
 * proxy-authentication pair describe *one* connection, so carrying them across
 * two is wrong — a `connection: close` would end the browser's keep-alive
 * channel on every single request. `x-forwarded-*` is filled in rather than
 * overwritten, so a real proxy in front of this one keeps what it said.
 */
function forwardHeaders(req: http.IncomingMessage): http.OutgoingHttpHeaders {
  const headers: http.OutgoingHttpHeaders = { ...req.headers };
  for (const name of [
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
  ]) {
    delete headers[name];
  }
  const client = req.socket.remoteAddress ?? "";
  headers["x-forwarded-proto"] = headers["x-forwarded-proto"] ?? "http";
  headers["x-forwarded-host"] = headers["x-forwarded-host"] ?? String(req.headers.host ?? "");
  headers["x-forwarded-for"] = [headers["x-forwarded-for"], client]
    .map((value) => (Array.isArray(value) ? value.join(", ") : value))
    .filter((value) => !!value)
    .join(", ");
  return headers;
}

/** An ordinary request: piped both ways, streamed rather than buffered. */
function proxyRequest(req: http.IncomingMessage, res: http.ServerResponse, targetPort: number): void {
  const upstream = http.request(
    {
      host: PANEL_HOST,
      port: targetPort,
      method: req.method,
      path: req.url,
      headers: forwardHeaders(req),
    },
    (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
    }
  );

  upstream.on("error", (err) => {
    // The browser is looking at the port this listener opened, so it is this
    // listener that has to explain why nothing came back.
    const code = (err as { code?: string }).code;
    const why =
      code === "ECONNREFUSED"
        ? `the panel is not answering on ${PANEL_HOST}:${targetPort} any more`
        : (err as Error).message;
    if (res.headersSent) {
      res.destroy();
      return;
    }
    res.writeHead(502, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
    res.end(`Served by the panel's extra listener, but the panel itself is unreachable: ${why}.\n`);
  });

  // A client that walks away (a closed tab, a skipped track) must not leave the
  // upstream request open.
  res.on("close", () => upstream.destroy());
  req.pipe(upstream);
}

/** A websocket upgrade: both sockets are handed over to each other. */
function proxyUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer, targetPort: number): void {
  const upstream = http.request({
    host: PANEL_HOST,
    port: targetPort,
    method: req.method,
    path: req.url,
    headers: forwardHeaders(req),
  });

  upstream.on("upgrade", (answer, upSocket, upHead) => {
    const lines = Object.entries(answer.headers).flatMap(([name, value]) =>
      Array.isArray(value) ? value.map((one) => `${name}: ${one}`) : [`${name}: ${value}`]
    );
    socket.write(`HTTP/1.1 ${answer.statusCode} ${answer.statusMessage}\r\n${lines.join("\r\n")}\r\n\r\n`);
    if (upHead?.length) socket.write(upHead);
    if (head?.length) upSocket.write(head);
    upSocket.pipe(socket);
    socket.pipe(upSocket);
  });

  upstream.on("error", () => socket.destroy());
  // Anything the client already sent before the upgrade arrived goes upstream.
  if (head?.length) upstream.write(head);
  upstream.end();
}

/* ------------------------------------------------------------------ binding */

/**
 * Is this panel answering on `port` already? True for its own earlier process
 * (a restart that did not free the port), for a second instance, and for a
 * reverse proxy in front of the panel — the three cases where "something else
 * is listening" is true but stopping that something would be the wrong advice.
 *
 * Answered by asking the port for `/api/health`, which only this panel returns
 * as that JSON shape; a bare nginx/Apache answers HTML.
 */
function panelAnswersOn(port: number, tls: boolean): Promise<boolean> {
  return new Promise((resolve) => {
    const options = {
      host: PANEL_HOST,
      port,
      path: "/api/health",
      timeout: 1500,
      headers: { accept: "application/json" },
      ...(tls ? { rejectUnauthorized: false } : {}),
    };
    const request = (tls ? https : http).get(options, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        if (body.length < 4096) body += chunk;
      });
      res.on("end", () => {
        try {
          const parsed = JSON.parse(body) as { ok?: boolean; database?: unknown };
          resolve(parsed.ok === true && !!parsed.database);
        } catch {
          resolve(false);
        }
      });
    });
    request.on("timeout", () => {
      request.destroy();
      resolve(false);
    });
    request.on("error", () => resolve(false));
  });
}

/** The process holding `port`, when the host's own tools will say (Linux `ss`). */
function portHolder(port: number): string | null {
  try {
    const out = execFileSync("ss", ["-ltnpH", `sport = :${port}`], {
      encoding: "utf8",
      timeout: 2000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const match = /users:\(\("([^"]+)"/.exec(out);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

/**
 * Stop the distribution's nginx so the panel can bind the port it holds.
 *
 * Only ever called for 80 or 443, and only after the bind failed *and* `ss`
 * named nginx as the process holding that port. The service stays installed;
 * the installer's own `release_web_ports` does the same thing at install time.
 */
function stopSystemNginx(): boolean {
  for (const [bin, args] of [
    ["systemctl", ["stop", "nginx"]],
    ["service", ["nginx", "stop"]],
  ] as const) {
    try {
      execFileSync(bin, [...args], {
        encoding: "utf8",
        timeout: 15_000,
        stdio: ["ignore", "pipe", "pipe"],
      });
      return true;
    } catch {
      /* try the next way of stopping it */
    }
  }
  return false;
}

/**
 * What a port that would not bind means: a failure to report, or a port that is
 * already serving this panel through something else (which is not a failure).
 */
type BindProblem = { kind: "failure" | "served" | "elsewhere"; sentence: string };

/**
 * The sentence for a port this panel is reached on without owning the socket.
 *
 * One wording, used twice: when the bind is refused, and when a failure that was
 * recorded earlier is re-checked and found to be stale.
 */
function servedSentence(port: number): string {
  return (
    `Port ${port} is already serving this panel — something bound it before this attempt (this panel's own ` +
    `process from before a restart, or a reverse proxy in front). Nothing was opened here, and nothing has ` +
    `to be: requests to ${port} reach the panel. Restart the panel if you want it to hold the port itself.`
  );
}

/** What an operator can do about a port that would not bind. */
async function bindProblem(port: number, err: unknown, tls: boolean): Promise<BindProblem> {
  const code = (err as { code?: string }).code;
  if (code === "EACCES" || code === "EPERM") {
    const note = privilegedPortNote(port);
    return {
      kind: "failure",
      sentence:
        `Nothing is listening on port ${port}: permission denied. ` +
        (note ||
          `The user the panel runs as may not bind it on this host; grant the privilege, or pick a port above 1024.`),
    };
  }
  if (code === "EADDRINUSE") {
    // The advice depends on who holds the port, and the old sentence assumed
    // nginx every time. A panel that is *already* answering there is not a
    // problem at all: it is the panel on the port the operator asked for.
    if (await panelAnswersOn(port, tls)) {
      return { kind: "served", sentence: servedSentence(port) };
    }
    // Something else owns the socket. That is not a failure to report: a reverse
    // proxy in front of the panel is a perfectly ordinary deployment, and the
    // panel is reachable on its own port regardless. Neither the overview nor the
    // ports card treats this as an error any more (see PanelListenerState).
    const holder = portHolder(port);
    return {
      kind: "elsewhere",
      sentence:
        `Port ${port} is served by ${holder ?? "another process"}, not by the panel — the panel answers on ` +
        `${internalPanelPort()}. If that service forwards here, this is the intended setup and nothing needs doing.`,
    };
  }
  return {
    kind: "failure",
    sentence: `Nothing is listening on port ${port}: ${(err as Error).message ?? "the port could not be bound"}.`,
  };
}

/** What a working port says about itself. */
function listeningSentence(port: number, targetPort: number, tls?: ServingCertificate): string {
  if (tls) {
    return `Serving https://${tls.domain} on port ${port}: every request is proxied to the panel process on ${PANEL_HOST}:${targetPort}, with the certificate issued for ${tls.domain}.`;
  }
  return `Serving port ${port}: every request is proxied to the panel process on ${PANEL_HOST}:${targetPort}.`;
}

/** The sentence for a TLS port when there is no certificate to serve. */
function noCertificateSentence(port: number, detail: string): string {
  return (
    `Nothing is listening on port ${port}: the panel serves https there itself, and ${detail}. ` +
    "Issue a certificate in Admin → SSL and this port comes up on its own — or put a reverse proxy in front instead."
  );
}

function startListener(
  port: number,
  targetPort: number,
  tls?: ServingCertificate
): Promise<{ entry: Entry } | { failure: string } | { served: string } | { elsewhere: string }> {
  return new Promise((resolve) => {
    const stats: Stats = { requests: 0 };
    const handler = (req: http.IncomingMessage, res: http.ServerResponse) => {
      stats.requests += 1;
      proxyRequest(req, res, targetPort);
    };
    let server: http.Server | https.Server;
    try {
      server = tls
        ? https.createServer({ key: tls.key, cert: tls.cert }, handler)
        : http.createServer(handler);
    } catch (err) {
      // A pair OpenSSL refuses (a truncated file, a key that does not match the
      // certificate): reported like any other port that cannot come up, never
      // thrown into the boot path.
      resolve({ failure: `Nothing is listening on port ${port}: the certificate could not be used (${(err as Error).message}).` });
      return;
    }
    server.on("upgrade", (req, socket, head) => {
      stats.requests += 1;
      proxyUpgrade(req, socket, head, targetPort);
    });

    let settled = false;
    server.once("error", (err) => {
      if (settled) return;
      settled = true;
      // Deciding what a taken port means needs a probe (is this panel already
      // answering there?), so the answer arrives asynchronously.
      void bindProblem(port, err, !!tls).then((problem) =>
        resolve(
          problem.kind === "served"
            ? { served: problem.sentence }
            : problem.kind === "elsewhere"
              ? { elsewhere: problem.sentence }
              : { failure: problem.sentence }
        )
      );
    });
    // An error after a successful bind (a connection reset the server socket
    // reports) must not take the panel down with it.
    server.on("error", (err) => {
      if (settled) console.error(`[panel-ports] :${port} listener error:`, (err as Error).message);
    });

    server.listen(port, BIND_HOST, () => {
      settled = true;
      resolve({ entry: { server, stats, ...(tls ? { tls } : {}) } });
    });
  });
}

function closeListener(server: http.Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
    // A live stream or an open event-source connection keeps `close` waiting;
    // nothing here is worth holding a shutdown open for.
    setTimeout(() => server.closeAllConnections?.(), 500).unref?.();
  });
}

/* -------------------------------------------------------------- the surface */

/**
 * Bind one extra port and proxy it to the panel (or to `targetPort`, which the
 * checks use to point a listener at their own little server).
 *
 * Never throws: a port the process may not bind, or that something else holds,
 * comes back as a `failed` report with the sentence explaining it.
 */
export async function openPanelListener(
  port: number,
  targetPort: number = internalPanelPort()
): Promise<PanelListenerReport> {
  const state = store();
  const wanted = Math.floor(Number(port));
  if (!Number.isFinite(wanted) || wanted <= 0 || wanted >= 65536) {
    return {
      port: wanted,
      state: "failed",
      detail: `${port} is not a port number this panel can listen on.`,
      requests: 0,
    };
  }
  const existing = state.listeners.get(wanted);
  if (existing) return listenerReport(wanted, existing, targetPort);

  // A TLS port is the panel's own HTTPS: it needs the certificate before it can
  // be bound at all, and "no certificate yet" is the answer an operator gets
  // instead of a listener that would fail every handshake.
  let tls: ServingCertificate | undefined;
  if (isTlsPort(wanted)) {
    const certificate = panelCertificate();
    if (!certificate.ok) {
      const failure = noCertificateSentence(wanted, certificate.detail);
      state.failures.set(wanted, failure);
      return { port: wanted, state: "failed", detail: failure, requests: 0 };
    }
    tls = certificate;
  }

  let outcome = await startListener(wanted, targetPort, tls);
  // The distribution's nginx is installed on every server, and its package
  // starts it at once with the stock "Welcome to nginx!" page on port 80. When
  // the operator asks the panel to answer on 80 or 443 itself — the setup
  // wizard, Admin → Server settings → Panel ports, or a reboot that brought
  // nginx back — that nginx is what would answer in the panel's place. Stop it
  // (it stays installed) and bind the port again. Only when nginx really holds
  // the port: a panel already served through a proxy in front comes back as
  // `served` above, not `elsewhere`, so that proxy is left alone.
  if ("elsewhere" in outcome && (wanted === 80 || wanted === 443) && portHolder(wanted) === "nginx") {
    if (stopSystemNginx()) outcome = await startListener(wanted, targetPort, tls);
  }
  if ("entry" in outcome) {
    state.listeners.set(wanted, outcome.entry);
    state.failures.delete(wanted);
    state.servedElsewhere.delete(wanted);
    state.heldElsewhere.delete(wanted);
    return listenerReport(wanted, outcome.entry, targetPort);
  }
  if ("served" in outcome) {
    // The panel is on the port already, through something this process did not
    // bind. That is the port working, not the port failing.
    state.failures.delete(wanted);
    state.heldElsewhere.delete(wanted);
    state.servedElsewhere.set(wanted, outcome.served);
    return listenerReport(wanted, undefined, targetPort);
  }
  if ("elsewhere" in outcome) {
    // Another process is on the port. Nothing is broken, so nothing is recorded
    // as a failure — the report says who is there and leaves it at that.
    state.failures.delete(wanted);
    state.servedElsewhere.delete(wanted);
    state.heldElsewhere.set(wanted, outcome.elsewhere);
    return listenerReport(wanted, undefined, targetPort);
  }
  state.servedElsewhere.delete(wanted);
  state.heldElsewhere.delete(wanted);
  state.failures.set(wanted, outcome.failure);
  return { port: wanted, state: "failed", detail: outcome.failure, requests: 0 };
}

/** Stop one extra listener (nothing else is affected). */
export async function closePanelListener(port: number): Promise<void> {
  const state = store();
  const entry = state.listeners.get(port);
  state.listeners.delete(port);
  state.failures.delete(port);
  state.servedElsewhere.delete(port);
  state.heldElsewhere.delete(port);
  if (entry) await closeListener(entry.server);
}

/** How one port stands right now — listening, failed, or not asked for. */
function listenerReport(port: number, entry: Entry | undefined, targetPort: number): PanelListenerReport {
  if (entry) {
    return {
      port,
      state: "listening",
      detail: listeningSentence(port, targetPort, entry.tls),
      requests: entry.stats.requests,
    };
  }
  // A port something else is serving this panel on is up: there is no listener
  // of ours to count requests on, but the operator's answer is "reaches here".
  const served = store().servedElsewhere.get(port);
  if (served) {
    return { port, state: "listening", detail: served, requests: 0 };
  }
  // Someone else's socket: up, not ours, not an error (see PanelListenerState).
  const held = store().heldElsewhere.get(port);
  if (held) {
    return { port, state: "elsewhere", detail: held, requests: 0 };
  }
  const failure = store().failures.get(port);
  return {
    port,
    state: failure ? "failed" : "stopped",
    detail: failure ?? `Nothing is listening on port ${port}.`,
    requests: 0,
  };
}

/**
 * Put the panel on the ports `choice` asks for, and report what happened.
 *
 * Idempotent: ports already open are left alone (their connections survive),
 * ports the new choice does not want are closed, and a port that failed before
 * is tried again — the reason it failed (privileges, a service holding it) is
 * exactly what an operator fixes between two attempts.
 */
export async function applyPanelPorts(choice: unknown): Promise<PanelPortsReport> {
  const state = store();
  const resolved = resolvePanelPorts({ choice, internalPort: internalPanelPort() });
  state.choice = resolved.choice;
  state.resolved = resolved;

  const wanted = new Set(resolved.extra);
  for (const port of [...state.listeners.keys()]) {
    if (!wanted.has(port)) await closePanelListener(port);
  }
  for (const port of [...state.failures.keys()]) {
    if (!wanted.has(port)) state.failures.delete(port);
  }
  for (const port of [...state.servedElsewhere.keys()]) {
    if (!wanted.has(port)) state.servedElsewhere.delete(port);
  }
  for (const port of [...state.heldElsewhere.keys()]) {
    if (!wanted.has(port)) state.heldElsewhere.delete(port);
  }
  for (const port of resolved.extra) await openPanelListener(port, resolved.internalPort);

  // The bind answer was recorded a moment ago, but what the Overview prints has
  // to be true *now*: a port can be answering this panel without this process
  // owning the socket — a proxy finished reloading, or an earlier copy of the
  // panel still holds it — and a failure that has since stopped applying is a
  // false error on the first screen an operator sees. One probe per failed port,
  // on loopback, only when there is something to re-check.
  for (const port of resolved.extra) {
    if (state.listeners.has(port) || state.servedElsewhere.has(port)) continue;
    if (!state.failures.has(port)) continue;
    if (await panelAnswersOn(port, isTlsPort(port))) {
      state.failures.delete(port);
      state.servedElsewhere.set(port, servedSentence(port));
    }
  }

  return panelPortsReport();
}

/**
 * Whether this process may bind a port below 1024: it is root, or it holds
 * CAP_NET_BIND_SERVICE — what a systemd unit grants with AmbientCapabilities,
 * or `setcap` on the node binary. Read from the kernel rather than assumed: the
 * answer decides whether the ports screens warn at all.
 */
export function canBindLowPorts(): boolean {
  if (typeof process.getuid === "function" && process.getuid() === 0) return true;
  try {
    const status = fs.readFileSync("/proc/self/status", "utf8");
    const hex = /^CapEff:\s*([0-9a-f]+)$/im.exec(status)?.[1] ?? "";
    if (hex === "") return false;
    // CAP_NET_BIND_SERVICE is capability 10, so it lives in the low 32 bits of
    // the effective set — read those rather than a 64-bit number this target
    // cannot represent.
    const low = Number.parseInt(hex.slice(-8), 16);
    return Number.isFinite(low) && (low & (1 << 10)) !== 0;
  } catch {
    return false;
  }
}

/** The ports the panel is on right now, without changing anything. */
export function panelPortsReport(): PanelPortsReport {
  const state = store();
  const extra = state.resolved.extra.map((port) =>
    listenerReport(port, state.listeners.get(port), state.resolved.internalPort)
  );
  const listening = extra.filter((one) => one.state === "listening").map((one) => one.port);
  return {
    choice: state.choice,
    privileged: canBindLowPorts(),
    internalPort: state.resolved.internalPort,
    desired: state.resolved.desired,
    extra,
    answering: [state.resolved.internalPort, ...listening],
    // A port another service holds is up, so it does not make the choice fail.
    ok: extra.every((one) => one.state === "listening" || one.state === "elsewhere"),
    tls: panelTlsReport(),
  };
}

/* ------------------------------------------------------------------- panel TLS */

/** What the SSL page needs to say about the panel's own HTTPS. */
export type PanelTlsReport = {
  /** The TLS ports the current choice asks the panel to serve. */
  ports: number[];
  /** One report per TLS port that was asked for (empty when none was). */
  listeners: PanelListenerReport[];
  /** True when any of them is really listening. */
  serving: boolean;
  /** The certificate on disk, as far as it can be read here. */
  certificate: { installed: boolean; domain: string | null; notAfter: string | null };
  /** One sentence an operator can act on. */
  sentence: string;
};

/**
 * Make the running TLS listeners serve the certificate that is on disk *now*.
 *
 * This is the step that never existed: a certificate could be issued, published
 * and applied to Icecast while the panel's own https port, if it was up at all,
 * kept the previous certificate. `setSecureContext` swaps the pair on a listening
 * socket, so a renewal does not drop a connection — and a port that failed for
 * want of a certificate is tried again here, because issuing one is exactly what
 * changes that answer. Never throws.
 */
export async function reloadPanelTls(): Promise<{ service: string; ok: boolean; detail: string }> {
  const state = store();
  const ports = state.resolved.extra.filter((port) => isTlsPort(port));
  if (ports.length === 0) {
    return {
      service: "panel HTTPS",
      ok: true,
      detail:
        "The panel is not serving https itself: its ports choice does not include 443. Choose \"80, 443 and 3000\" in Admin → Server settings → Panel ports to serve https here, or keep a reverse proxy in front.",
    };
  }

  const notes: string[] = [];
  let ok = true;
  for (const port of ports) {
    const entry = state.listeners.get(port);
    if (!entry) {
      // Not up: either it failed for want of a certificate (which a fresh
      // issuance just fixed) or it was never asked for. Try again either way.
      const report = await openPanelListener(port, state.resolved.internalPort);
      ok = ok && report.state === "listening";
      notes.push(report.detail);
      continue;
    }
    const certificate = panelCertificate();
    if (!certificate.ok) {
      await closePanelListener(port);
      ok = false;
      notes.push(noCertificateSentence(port, certificate.detail));
      continue;
    }
    if (entry.tls && entry.tls.cert === certificate.cert && entry.tls.key === certificate.key) {
      notes.push(`port ${port} is already serving the certificate for ${certificate.domain}.`);
      continue;
    }
    try {
      (entry.server as https.Server).setSecureContext({ key: certificate.key, cert: certificate.cert });
      entry.tls = certificate;
      notes.push(`port ${port} now serves the certificate for ${certificate.domain} (swapped on the running listener, no connection dropped).`);
    } catch (err) {
      await closePanelListener(port);
      const report = await openPanelListener(port, state.resolved.internalPort);
      ok = ok && report.state === "listening";
      notes.push(`${port} could not take the new certificate in place (${(err as Error).message}); ${report.detail}`);
    }
  }
  return { service: "panel HTTPS", ok, detail: notes.join(" ") };
}

/**
 * Stop serving the panel's own https.
 *
 * Called when the certificate is removed: a listener with nothing valid to serve
 * is worse than no listener at all, because a browser reaches it and gets a
 * warning rather than a clean "nothing here".
 */
export async function stopPanelTls(): Promise<void> {
  const state = store();
  for (const port of state.resolved.extra.filter((port) => isTlsPort(port))) {
    await closePanelListener(port);
  }
}

/**
 * How the panel's own HTTPS stands right now — for the SSL page, which is where
 * an operator looks when their domain does not answer over https.
 */
export function panelTlsReport(): PanelTlsReport {
  const state = store();
  const ports = state.resolved.extra.filter((port) => isTlsPort(port));
  const listeners = ports.map((port) =>
    listenerReport(port, state.listeners.get(port), state.resolved.internalPort)
  );
  const serving = listeners.some((one) => one.state === "listening");
  const certificate = panelCertificate();
  const meta = certMeta();
  const installed = certificate.ok;
  const domain = certificate.ok ? certificate.domain : meta?.domain ?? null;

  const certificateLine = installed
    ? `This panel serves https://${domain} itself on port ${ports.join(", ")} with the certificate from Admin → SSL — no reverse proxy is involved.`
    : `No certificate is installed on this host, so nothing can answer over https for ${domain ?? "this domain"}: issue one in Admin → SSL.`;

  const sentence =
    ports.length === 0
      ? `Nothing on this host is serving https for ${domain ?? "this domain"} unless a reverse proxy in front of the panel is: the panel's ports choice does not include 443. Pick "80, 443 and 3000" in Admin → Server settings → Panel ports to let the panel serve it itself.${installed ? " The certificate is installed and ready." : " (There is no certificate here yet either — Admin → SSL issues one.)"}`
      : serving
        ? certificateLine
        : `${listeners.find((one) => one.state !== "listening")?.detail ?? "Nothing is listening on the panel's https port."}`;

  return {
    ports,
    listeners,
    serving,
    certificate: { installed, domain, notAfter: meta?.notAfter ?? null },
    sentence,
  };
}

/**
 * Apply the saved choice (`panel_ports`, defaulting to `PANEL_PORTS` in the
 * environment — see src/lib/settings.ts). Never throws: this runs at boot, and
 * a database that is not up yet must not stop the panel from serving.
 */
export async function applySavedPanelPorts(): Promise<PanelPortsReport | null> {
  try {
    return await applyPanelPorts(await getSetting("panel_ports"));
  } catch (err) {
    console.error("[panel-ports] could not read the saved port choice:", (err as Error).message);
    return null;
  }
}

/** Close every extra listener (used by the checks, and by nothing at run time). */
export async function stopPanelListeners(): Promise<void> {
  const state = store();
  const open = [...state.listeners.values()];
  state.listeners.clear();
  state.failures.clear();
  await Promise.all(open.map((entry) => closeListener(entry.server)));
}
