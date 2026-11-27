/**
 * Which ports this panel answers on.
 *
 * The problem this exists for: a fair number of hosting providers block port
 * 3000 — the panel's own default — so a self-hoster finishes the install, opens
 * `http://<server-ip>:3000/setup` and gets nothing. The panel was already
 * reachable in that situation through `install.sh`'s proxy modes (nginx, Caddy,
 * Cloudflare Tunnel), but all of them put something else in front of the panel.
 * This module is the third answer: let the panel itself also answer on port 80,
 * chosen from the setup wizard, with nothing installed or configured in front of
 * it.
 *
 * The labels name the two ports an operator cares about (their panel's 3000 and
 * the provider's 80), while the ports themselves are resolved against the port
 * this process was really started on — see {@link resolvePanelPorts}.
 *
 * A port is *internal* or *extra*:
 *
 *   - the **internal** port is the one the Next process itself binds
 *     (`PORT`, 3000 by default — `install.sh`'s systemd unit sets it);
 *   - an **extra** port is any other port the choice asks for. Nothing in Next
 *     can bind a second port, so those are served by a small listener the panel
 *     starts itself (src/lib/panel-listener.ts) that proxies to the internal
 *     port.
 *
 * Pure on purpose — no `node:http`, no database, no clock — so the wizard (a
 * client component), the run-time listener and `scripts/verify-ports.ts` all
 * decide from the same table, and so the wording an operator reads is asserted
 * rather than trusted.
 *
 * The choices are deliberately fixed rather than a free-text port, and there are
 * two deliberate limits:
 *
 *   - **Nothing here closes a port.** Next is bound to the internal port for the
 *     life of the process, so a choice can only *add* ports. That is why there
 *     is no "port 80 only" option: it would be a promise the panel cannot keep,
 *     and an operator who picked it would still find 3000 open and — worse —
 *     would think it had been closed.
 *   - **Port 80 is the only extra port offered.** It is the port a provider is
 *     most likely to leave open, it is the one `http://your-server/` needs, and
 *     it is the one the installer's own proxy modes already use — so a host that
 *     blocks 3000 has one obvious answer rather than a port to guess at.
 */

/** A choice, as it is stored in `panel_ports` and posted by the wizard. */
export type PanelPortChoice = "3000" | "80+3000" | "80+443+3000";

/**
 * The extra port the panel serves **https** on.
 *
 * Every other extra port is plain HTTP. This one is the exception, and it exists
 * for one bug: an install with nothing in front of it — the default `none`
 * exposure, or a panel serving itself on port 80 — had **no HTTPS listener for
 * its own domain anywhere**. The certificate was issued, published and applied to
 * Icecast (so streams answered on `https://`), the SSL page said "applied", and
 * `https://radio.example.com` still refused: nothing on the host was listening on
 * 443. A reverse proxy (nginx, Caddy) was the only thing that ever served 443, and
 * the default install does not run one in front.
 *
 * So the panel serves it itself, with the certificate it issued: same listener
 * machinery as port 80 (src/lib/panel-listener.ts), one `https.createServer` with
 * the panel's certificate in front of it. It is offered as part of a choice rather
 * than switched on by surprise, because it binds a privileged port and needs a
 * certificate to exist first.
 */
export const PANEL_TLS_PORTS: readonly number[] = [443];

/** True when a port the panel answers on is served over TLS. */
export function isTlsPort(port: number): boolean {
  return PANEL_TLS_PORTS.includes(port);
}

/** What an install gets when nobody chose anything. */
export const DEFAULT_PANEL_PORT_CHOICE: PanelPortChoice = "3000";

/** The port a Next process binds when `PORT` says nothing. */
export const DEFAULT_INTERNAL_PORT = 3000;

export type PanelPortOption = {
  id: PanelPortChoice;
  /** The label in the wizard's list, and in Admin → Server settings. */
  label: string;
  /**
   * The ports this choice *adds*, as an operator thinks of them. The panel's own
   * port is always answered on as well — a choice never closes one — so it is not
   * listed here.
   */
  extraPorts: number[];
  /** One sentence: what an operator gets, and when to pick it. */
  detail: string;
};

/**
 * The choices, in the order they are offered. The default is first because it
 * is what almost every install wants.
 */
export const PANEL_PORT_OPTIONS: readonly PanelPortOption[] = [
  {
    id: "3000",
    label: "3000 only",
    extraPorts: [],
    detail:
      "The default: the panel answers where the installer put it, and nothing else is opened.",
  },
  {
    id: "80+3000",
    label: "80 and 3000",
    extraPorts: [80],
    detail:
      "Pick this when your host blocks port 3000: the panel also answers on port 80, so http://your-server/ works with no proxy in front of it, and the installer's port 3000 link keeps working.",
  },
  {
    id: "80+443+3000",
    label: "80, 443 and 3000",
    extraPorts: [80, 443],
    detail:
      "The same, plus https://your-server/ : the panel serves TLS itself on port 443 with the certificate issued in Admin → SSL, for a host with no proxy of its own. It needs a certificate first — with none issued, port 443 says so and everything else keeps working.",
  },
];

/**
 * A choice from anything an operator or a config file may have written.
 *
 * Tolerant by design: `PANEL_PORTS` is set by hand (`80`, `80+3000`, `80,3000`,
 * `3000 80`, `both`), the wizard posts an id, and a value from an older or newer
 * release is not something to fail an install over. Anything that names port 80
 * means "and port 80 too" — a bare `80` included, because the panel cannot stop
 * serving its own process port and pretending otherwise is the one reading that
 * would mislead. Anything else becomes the default rather than an error.
 */
export function normalizePanelPortChoice(value: unknown): PanelPortChoice {
  if (typeof value !== "string") return DEFAULT_PANEL_PORT_CHOICE;
  const text = value.trim().toLowerCase().replace(/\s+/g, " ");
  if (!text) return DEFAULT_PANEL_PORT_CHOICE;
  if (text === "both" || text === "all") return "80+3000";

  // Any separator works: "+", ",", ", ", " ", "&", "and".
  const ports = text
    .split(/[^0-9]+/)
    .filter(Boolean)
    .map((n) => Number(n));
  // A mention of 443 means "serve https from the panel itself" — and with it
  // comes 80, because a host that needs one of the two ports a browser reaches
  // by default needs the other one too (an http request that is redirected to
  // https has to land somewhere). Saying `443` alone is therefore read as
  // `80+443+3000`, exactly as `80` alone is read as `80+3000`.
  if (ports.includes(443)) return "80+443+3000";
  return ports.includes(80) ? "80+3000" : DEFAULT_PANEL_PORT_CHOICE;
}

/** The option behind a choice — never undefined, thanks to the normalizer. */
export function panelPortOption(choice: unknown): PanelPortOption {
  const id = normalizePanelPortChoice(choice);
  return PANEL_PORT_OPTIONS.find((option) => option.id === id) ?? PANEL_PORT_OPTIONS[0];
}

/** The option group's label for a choice, e.g. `80 and 3000`. */
export function panelPortChoiceLabel(choice: unknown): string {
  return panelPortOption(choice).label;
}

/**
 * True when a choice opens a port below 1024 (today: 80 and 443), which only a
 * privileged process may bind. The installer's systemd unit runs the panel as
 * root, so this is what an install gets for free — and what a container or a
 * foreground `npm start` needs to be warned about *before* setup finishes.
 */
export function needsPrivilegedPort(choice: unknown): boolean {
  return panelPortOption(choice).extraPorts.some((port) => port < 1024);
}

/** Ports as a sentence fragment: `80 and 3000`, `3000`, `""` for none. */
export function portsLabel(ports: readonly number[]): string {
  const list = ports.filter((port) => Number.isFinite(port) && port > 0);
  if (list.length === 0) return "";
  if (list.length === 1) return String(list[0]);
  return `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`;
}

/**
 * A note for a port that only root (or a process holding CAP_NET_BIND_SERVICE)
 * may bind, or `""` for an ordinary port. The installer's systemd unit runs the
 * panel as root, so this is what an install gets for free — and what a
 * non-root run (a container, a foreground `npm start`) is told about.
 */
export function privilegedPortNote(port: number): string {
  if (port >= 1024) return "";
  return `Port ${port} is a privileged port: the panel must run as root (the installer's systemd unit does) or hold CAP_NET_BIND_SERVICE, otherwise nothing is bound there.`;
}

export type ResolvedPanelPorts = {
  choice: PanelPortChoice;
  /** The port the Next process itself binds. */
  internalPort: number;
  /** Every port the panel should answer on, internal one included. */
  desired: number[];
  /** The ports that need a listener of their own (desired minus internal). */
  extra: number[];
};

/**
 * The choice turned into ports, against the port this process actually binds.
 *
 * `internalPort` is a parameter rather than a read of `process.env` so the
 * wizard, the listener and the checks all resolve the same way and a wrong
 * `PORT` cannot silently invent a listener on a port the panel is already on
 * (the internal port is filtered out of `extra`).
 */
export function resolvePanelPorts(input?: {
  choice?: unknown;
  internalPort?: number | null;
}): ResolvedPanelPorts {
  const choice = normalizePanelPortChoice(input?.choice);
  const internal = Math.floor(Number(input?.internalPort));
  const internalPort =
    Number.isFinite(internal) && internal > 0 && internal < 65536 ? internal : DEFAULT_INTERNAL_PORT;
  // The panel's own port always comes first, and a port the choice asks for that
  // happens to *be* the internal one is not opened twice.
  const extra = panelPortOption(choice).extraPorts.filter((port) => port !== internalPort);
  return {
    choice,
    internalPort,
    desired: [internalPort, ...extra],
    extra,
  };
}

/**
 * The sentence an operator reads about their choice, e.g.
 * `The panel answers on 80 and 3000 (the process itself listens on 3000).`
 */
export function panelPortsSentence(resolved: ResolvedPanelPorts): string {
  const on = portsLabel(resolved.desired);
  const extra = portsLabel(resolved.extra);
  if (!extra) return `The panel answers on ${on}.`;
  const tls = PANEL_TLS_PORTS.filter((port) => resolved.extra.includes(port));
  const tlsNote = tls.length > 0 ? `, with https on ${portsLabel(tls)} and the certificate issued in Admin → SSL` : "";
  return `The panel answers on ${on}: the process itself listens on ${resolved.internalPort} and ${extra} ${
    resolved.extra.length === 1 ? "is" : "are"
  } served by a second listener that proxies to it${tlsNote}.`;
}
