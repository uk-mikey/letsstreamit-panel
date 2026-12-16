/**
 * Hostname rules for values that reach generated web-server configuration.
 *
 * A domain name is not just display text: the nginx site config puts it on a
 * `server_name` line. An unchecked newline or semicolon could add extra nginx
 * directives. Keep one strict parser here so every caller agrees on what a
 * valid name is.
 */

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * Turn operator input (`https://radio.example.com/`, `Radio.Example.com.`) into
 * a lower-case hostname. Returns null when the value is not a hostname, an IPv4
 * address or a leading `*.` wildcard. Underscore (`_`), ports, paths and spaces
 * are not accepted.
 */
export function normalizeHostname(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let value = raw.trim().toLowerCase();
  if (!value) return null;
  value = value
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "")
    .replace(/\.$/, "");
  if (value.length === 0 || value.length > 253) return null;

  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(value)) {
    const parts = value.split(".").map(Number);
    return parts.every((part) => Number.isInteger(part) && part >= 0 && part <= 255) ? value : null;
  }

  const wildcard = value.startsWith("*.");
  const host = wildcard ? value.slice(2) : value;
  if (!host || host.length > 253) return null;
  const labels = host.split(".");
  if (!labels.every((label) => LABEL.test(label))) return null;
  // nginx server_name also allows `_` as its catch-all, but that is a fallback
  // chosen by the renderer, not a hostname an operator should save.
  return wildcard ? `*.${host}` : host;
}

/** The value safe to put in an nginx server_name line. */
export function safeNginxHost(raw: unknown): string {
  return normalizeHostname(raw) ?? "_";
}

/** True when a filesystem path is safe to put unquoted in an nginx directive. */
export function isSafeNginxPath(raw: unknown): raw is string {
  return typeof raw === "string" && /^\/[A-Za-z0-9._/@+-]+$/.test(raw);
}

/** A path safe for generated nginx config, or the supplied fallback. */
export function safeNginxPath(raw: unknown, fallback: string): string {
  return isSafeNginxPath(raw) ? raw : fallback;
}

/** A TCP port safe to interpolate into a proxy_pass line. */
export function safePort(raw: unknown, fallback = 3000): number {
  const port = typeof raw === "number" ? raw : Number(raw);
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : fallback;
}
