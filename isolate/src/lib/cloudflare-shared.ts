/**
 * Cloudflare proxy — the pure half.
 *
 * Everything here is a function of its arguments: no `fetch`, no `process.env`,
 * no database. That matters for two reasons:
 *
 *   * the admin panel (a client component) and the admin API route both need
 *     the same vocabulary — "is this record proxied", "which record serves this
 *     hostname", "is this SSL mode going to loop";
 *   * the decision that is easiest to get wrong is *which* record an operator is
 *     about to flip. Turning the orange cloud off for the wrong hostname takes
 *     a station offline, so the matching rule is written down here once and
 *     checked in scripts/verify-cloudflare.ts rather than being re-derived
 *     inside a click handler.
 *
 * The network half lives in src/lib/cloudflare.ts and imports this.
 */

/** Cloudflare's zone SSL/TLS mode. `strict` is "Full (strict)". */
export type SslMode = "off" | "flexible" | "full" | "strict";

export const SSL_MODES: { id: SslMode; label: string; note: string }[] = [
  {
    id: "strict",
    label: "Full (strict)",
    // What Cloudflare expects when the origin has a certificate it can verify.
    // The panel issues Let's Encrypt certs from Admin → Server settings → SSL.
    note: "Encrypted edge → origin and the origin certificate is verified. What a panel with a Let's Encrypt certificate wants.",
  },
  {
    id: "full",
    label: "Full",
    note: "Encrypted edge → origin, but the origin's certificate is not verified — needed for a self-signed certificate.",
  },
  {
    id: "flexible",
    label: "Flexible",
    // The dangerous one for this app: the origin is still speaking plain HTTP
    // while the visitor is on HTTPS, and every URL the panel builds and every
    // session cookie is https-only.
    note: "Visitors get HTTPS but the panel is reached over plain HTTP. Do not use it with this app — sign-in redirects loop.",
  },
  {
    id: "off",
    label: "Off (no HTTPS)",
    note: "Cloudflare serves the site over plain HTTP only.",
  },
];

export function validSslMode(value: unknown): value is SslMode {
  return (
    value === "off" || value === "flexible" || value === "full" || value === "strict"
  );
}

export function sslModeLabel(mode: string | null | undefined): string {
  return SSL_MODES.find((m) => m.id === mode)?.label ?? "Unknown";
}

/**
 * Whether the zone's SSL mode can sit in front of a proxied record without
 * breaking sign-in. `flexible` and `off` cannot: the browser is on https, so
 * the session cookie is accepted, but the panel sees an http request and the
 * auth gate bounces it straight back to /auth — an endless loop rather than a
 * clear error, which is why the panel warns before the proxy is turned on.
 */
export function sslModeProxiesSafely(mode: string | null | undefined): boolean {
  return mode === "full" || mode === "strict";
}

/* --------------------------------------------------------------------------- *
 * Records
 * ------------------------------------------------------------------------ */

/** The record types Cloudflare can put behind the proxy. */
export const PROXIABLE_TYPES: readonly string[] = ["A", "AAAA", "CNAME"];

export function proxiableType(type: string): boolean {
  return PROXIABLE_TYPES.includes(String(type || "").toUpperCase());
}

/** The shape the panel and the API hand around — never the raw API payload. */
export type DnsRecord = {
  id: string;
  type: string;
  name: string;
  content: string;
  /** The orange cloud. */
  proxied: boolean;
  /** False for types Cloudflare will not proxy (TXT, MX, NS, …). */
  proxiable: boolean;
  /** Cloudflare's seconds, or 1 for "Auto". */
  ttl: number;
};

/** Lower-case, no trailing dot, no port, no brackets — what DNS compares on. */
export function normalizeHost(value: string | null | undefined): string {
  let host = String(value ?? "").trim().toLowerCase();
  if (host.startsWith("[")) {
    const end = host.indexOf("]");
    if (end > 0) host = host.slice(1, end);
  } else if ((host.match(/:/g) || []).length === 1) {
    // A host:port pair — but an IPv6 literal is all colons, so only a *single*
    // colon can be a port separator. Stripping the tail of "2606:4700::1" would
    // leave "2606:4700:", which is not an address at all.
    const at = host.lastIndexOf(":");
    if (at > 0 && /^\d+$/.test(host.slice(at + 1))) host = host.slice(0, at);
  }
  return host.replace(/\.$/, "");
}

export function sameHostname(a: string | null | undefined, b: string | null | undefined): boolean {
  return normalizeHost(a) === normalizeHost(b) && normalizeHost(a) !== "";
}

/**
 * Whether a record's own name answers for `host`.
 *
 * `exact` is the record you would flip for this hostname. `wildcard` is the
 * fallback Cloudflare uses when no more specific record exists — a `*` record
 * (or a CNAME whose name is a parent of the host), which is genuinely what
 * serves traffic, so the panel shows it rather than claiming "no record".
 */
export function recordServesHost(
  recordName: string,
  host: string
): "exact" | "wildcard" | null {
  const name = normalizeHost(recordName);
  const target = normalizeHost(host);
  if (!name || !target) return null;
  if (name === target) return "exact";

  // `*.example.com` and the bare `example.com` both cover sub.example.com.
  const bare = name.startsWith("*.") ? name.slice(2) : null;
  if (bare) {
    const prefix = target.slice(0, Math.max(0, target.length - bare.length - 1));
    if (prefix !== "" && !prefix.includes(".") && target.endsWith(`.${bare}`)) return "wildcard";
    // `*.example.com` matches one label only; a deeper name is not covered.
  }
  return null;
}

/**
 * The record an operator means by "the record for this host".
 *
 * Preference order is deliberate: an exact name beats a wildcard, and among
 * records for the same name a proxiable type beats a non-proxiable one (an A
 * and a TXT may share a name; only one of them has an orange cloud). Longest
 * name wins inside the wildcard tier, which is how DNS itself resolves.
 */
export function pickRecord(records: DnsRecord[], host: string): DnsRecord | null {
  const candidates = (records || []).filter((r) => r && recordServesHost(r.name, host));
  if (candidates.length === 0) return null;

  const rank = (r: DnsRecord, kind: "exact" | "wildcard") => [
    kind === "exact" ? 0 : 1,
    r.proxiable ? 0 : 1,
    -normalizeHost(r.name).length,
  ];

  let best: DnsRecord | null = null;
  let bestRank: number[] | null = null;
  for (const record of candidates) {
    const kind = recordServesHost(record.name, host)!;
    const value = rank(record, kind);
    if (!bestRank || compare(value, bestRank) < 0) {
      best = record;
      bestRank = value;
    }
  }
  return best;
}

function compare(a: number[], b: number[]): number {
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

/** The `name` to send when creating a record: `@` means the zone apex. */
export function recordNameFor(host: string, zoneName: string): string {
  const target = normalizeHost(host);
  const zone = normalizeHost(zoneName);
  if (!target) return "";
  if (!zone || target === zone) return "@";
  if (target.endsWith(`.${zone}`)) return target;
  // Not inside the zone — send the FQDN and let the API reject it, rather than
  // inventing a relative name that would land somewhere unintended.
  return target;
}

/** `1` is Cloudflare's "Auto", which is what it returns for a proxied record. */
export function ttlLabel(ttl: number | null | undefined): string {
  const value = Number(ttl);
  if (!Number.isFinite(value) || value <= 0) return "—";
  return value === 1 ? "Auto" : `${value}s`;
}

/* --------------------------------------------------------------------------- *
 * Addresses
 * ------------------------------------------------------------------------ */

function ipv4Ok(value: string): boolean {
  const parts = value.split(".");
  if (parts.length !== 4) return false;
  return parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255);
}

/**
 * A plausible address literal. Structure only — whether it is *public* is the
 * server's call (src/lib/net-guard.ts), which is also what refuses an origin
 * pointed at a private address.
 */
export function isIpLiteral(value: string | null | undefined): boolean {
  const text = normalizeHost(value);
  if (!text) return false;
  if (ipv4Ok(text)) return true;
  // Permissive IPv6: hex groups and at most one "::".
  if (!/^[0-9a-f:]+$/.test(text) || !text.includes(":")) return false;
  if ((text.match(/::/g) || []).length > 1) return false;
  return text.split(":").every((group) => group === "" || /^[0-9a-f]{1,4}$/.test(group));
}

/* --------------------------------------------------------------------------- *
 * What the panel should offer
 * ------------------------------------------------------------------------ */

export type ProxyState =
  | { state: "unconfigured" }
  | { state: "no-zone"; error: string }
  | { state: "no-record"; name: string }
  | { state: "not-proxiable"; record: DnsRecord }
  | { state: "proxied"; record: DnsRecord; sslWarning: boolean }
  | { state: "dns-only"; record: DnsRecord };

export type ProxyInput = {
  /** Token + zone id present in the environment. */
  configured: boolean;
  /** The zone looked up successfully (`null` when it could not be read). */
  zone: { name: string } | null;
  /** Why the zone could not be read — a permission hint, usually. */
  zoneError?: string | null;
  record: DnsRecord | null;
  host: string;
  sslMode: string | null;
};

/**
 * The one place that decides what the admin is being offered, so the badge, the
 * buttons and the API's own guard cannot disagree.
 *
 * A proxied record in a zone whose SSL mode cannot carry an https origin is the
 * case worth being loud about — see `sslModeProxiesSafely`.
 */
export function describeProxyState(input: ProxyInput): ProxyState {
  if (!input.configured) return { state: "unconfigured" };
  if (!input.zone) {
    return { state: "no-zone", error: input.zoneError || "The Cloudflare zone could not be read." };
  }
  if (!input.record) {
    return { state: "no-record", name: recordNameFor(input.host, input.zone.name) };
  }
  if (!input.record.proxiable) return { state: "not-proxiable", record: input.record };
  if (input.record.proxied) {
    return {
      state: "proxied",
      record: input.record,
      sslWarning: !sslModeProxiesSafely(input.sslMode),
    };
  }
  return { state: "dns-only", record: input.record };
}

/** Whether the panel should offer the "turn the proxy on" control. */
export function canEnableProxy(state: ProxyState): boolean {
  return state.state === "no-record" || state.state === "dns-only";
}

/** Whether the panel should offer the "turn the proxy off" control. */
export function canDisableProxy(state: ProxyState): boolean {
  return state.state === "proxied";
}

/**
 * Does the live record still point at this server? A stale A record is the most
 * common reason "the domain points here" is not true, and the panel is the one
 * place that knows both halves.
 */
export function originMatches(
  record: DnsRecord | null,
  originIp: string | null | undefined
): boolean | null {
  const ip = normalizeHost(originIp);
  if (!record || !ip) return null;
  // A proxied CNAME's content is a Cloudflare-generated target, not the origin.
  if (record.type.toUpperCase() === "CNAME") return null;
  return normalizeHost(record.content) === ip;
}

/* --------------------------------------------------------------------------- *
 * Failure copy
 * ------------------------------------------------------------------------ */

export type CfErrorCode =
  | "not_configured"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "rate_limited"
  | "api"
  | "network";

/**
 * Cloudflare answers a token that lacks a scope with 403 and a body that says
 * nothing useful about which scope. These sentences say which permission to add
 * instead, because "Authentication error" leaves an operator stuck.
 */
export function cloudflareErrorMessage(code: CfErrorCode, detail?: string | null): string {
  switch (code) {
    case "not_configured":
      return "Cloudflare is not configured — save CLOUDFLARE_API_TOKEN and CLOUDFLARE_ZONE_ID in Admin → Integrations → Cloudflare to manage the proxy from here.";
    case "unauthorized":
      return "Cloudflare rejected CLOUDFLARE_API_TOKEN. Create a token with Zone → DNS → Edit and Zone → Zone Settings → Edit, then replace the value.";
    case "forbidden":
      return "That Cloudflare token is valid but not allowed to change DNS or SSL settings. Add Zone → DNS → Edit (and Zone → Zone Settings → Edit for the SSL mode).";
    case "not_found":
      return "Cloudflare has no such zone or record. Check CLOUDFLARE_ZONE_ID — it is the hex id from the zone's overview page, not the domain name.";
    case "rate_limited":
      return "Cloudflare is rate limiting this panel. Wait a minute and try again.";
    case "network":
      return "The panel could not reach api.cloudflare.com — check the server's outbound network and try again.";
    default:
      return detail ? `Cloudflare refused that request: ${detail}` : "Cloudflare refused that request.";
  }
}
