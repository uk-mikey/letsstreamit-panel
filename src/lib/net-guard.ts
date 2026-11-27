/**
 * Outbound network guard (SSRF protection).
 *
 * Two of this panel's outbound targets are typed in by a user, not by the
 * operator: webhook URLs (pasted by a station owner) and relay hosts (entered
 * in the relay form). Both become a server-side request — an HTTP fetch and a
 * TCP connect — so an unchecked value turns the panel into a reachability
 * oracle for whatever network the box sits in: 127.0.0.1 services, RFC1918
 * neighbours, and the 169.254.169.254 cloud-metadata endpoint being the
 * interesting ones. Delivery status is even echoed back into the Integrations
 * tab, so a blind probe would come with its own answer.
 *
 * The guard is dependency-free and works in two steps:
 *
 *   1. structure — absolute http(s) only, a host must be present, and no
 *      `user:pass@` in the URL (which also confuses host parsing downstream).
 *   2. addresses — the hostname, and *every* address it resolves to, must be a
 *      global one. Loopback, RFC1918/CGNAT, link-local (incl. metadata),
 *      TEST-NET, multicast, reserved, IPv6 ULA/link-local, and IPv4-mapped
 *      forms of all of those are refused.
 *
 * Callers check a value when it is stored *and* again immediately before the
 * request, so a name that later starts answering with 127.0.0.1 does not get
 * through. A relay probe connects to the address it just validated, which
 * closes the same window for TCP.
 */

import dns from "node:dns/promises";
import net from "node:net";

export type GuardFailure = {
  ok: false;
  /** Why it was refused — lets callers map to their own wording. */
  code: "input" | "parse" | "protocol" | "credentials" | "private" | "dns";
  error: string;
};

export type Guard<T> = { ok: true; value: T } | GuardFailure;

function fail(code: GuardFailure["code"], error: string): GuardFailure {
  return { ok: false, code, error };
}

/* ---------------------------------------------------------------------------
 * Address classification
 * ------------------------------------------------------------------------ */

/** [network, prefix length] — anything inside these is not the public internet. */
const BLOCKED_V4: readonly (readonly [string, number])[] = [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8], // RFC1918
  ["100.64.0.0", 10], // CGNAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, incl. 169.254.169.254 metadata
  ["172.16.0.0", 12], // RFC1918
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // TEST-NET-1
  ["192.88.99.0", 24], // 6to4 relay anycast
  ["192.168.0.0", 16], // RFC1918
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // TEST-NET-2
  ["203.0.113.0", 24], // TEST-NET-3
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved (incl. 255.255.255.255)
];

const BLOCKED_V6: readonly (readonly [string, number])[] = [
  ["::", 128], // unspecified
  ["::1", 128], // loopback
  ["64:ff9b::", 96], // NAT64 — embeds an IPv4 target
  ["100::", 64], // discard-only
  ["2001:db8::", 32], // documentation
  ["fc00::", 7], // unique local
  ["fe80::", 10], // link-local
  ["ff00::", 8], // multicast
  ["2002::", 16], // 6to4 — embeds an IPv4 target
];

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let out = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number(part);
    if (value > 255) return null;
    out = out * 256 + value;
  }
  return out >>> 0;
}

function ipv4Blocked(value: number): boolean {
  for (const [network, bits] of BLOCKED_V4) {
    const base = ipv4ToInt(network);
    if (base === null) continue;
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    if ((value & mask) >>> 0 === (base & mask) >>> 0) return true;
  }
  return false;
}

/** Expand an IPv6 literal (any legal form, incl. embedded IPv4) to 8 groups. */
function ipv6Groups(ip: string): number[] | null {
  let text = ip;
  const zone = text.indexOf("%");
  if (zone >= 0) text = text.slice(0, zone);

  // `::ffff:127.0.0.1` and friends: fold the dotted quad into two groups.
  if (text.includes(".")) {
    const at = text.lastIndexOf(":");
    const v4 = ipv4ToInt(text.slice(at + 1));
    if (v4 === null) return null;
    text = `${text.slice(0, at)}:${((v4 >>> 16) & 0xffff).toString(16)}:${(v4 & 0xffff).toString(16)}`;
  }

  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const parts =
    halves.length === 2
      ? [...head, ...new Array(Math.max(0, 8 - head.length - tail.length)).fill("0"), ...tail]
      : head;
  if (parts.length !== 8) return null;

  const groups: number[] = [];
  for (const part of parts) {
    if (!/^[0-9a-f]{1,4}$/i.test(part)) return null;
    groups.push(parseInt(part, 16));
  }
  return groups;
}

/** True when the first `bits` bits of two 128-bit addresses are equal. */
function prefixMatches(address: number[], network: number[], bits: number): boolean {
  let remaining = bits;
  for (let i = 0; i < 8 && remaining > 0; i += 1) {
    const take = Math.min(16, remaining);
    const mask = (0xffff << (16 - take)) & 0xffff;
    if ((address[i] & mask) !== (network[i] & mask)) return false;
    remaining -= take;
  }
  return true;
}

function ipv6Blocked(groups: number[]): boolean {
  // IPv4-mapped (::ffff:a.b.c.d) is judged as the IPv4 address it carries.
  const mapped = groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff;
  if (mapped) return ipv4Blocked(groups[6] * 65536 + groups[7]);

  for (const [network, bits] of BLOCKED_V6) {
    const base = ipv6Groups(network);
    if (base === null) continue;
    if (prefixMatches(groups, base, bits)) return true;
  }
  return false;
}

/** Brackets are part of `URL#hostname` for IPv6, but not of the address. */
function unbracket(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

function canonicalHost(host: string): string {
  return unbracket(host.trim()).toLowerCase().replace(/\.$/, "");
}

/**
 * Is `ip` inside the network `cidr` ("173.245.48.0/20", "2400:cb00::/32")?
 *
 * An unparseable address or network answers false, and an IPv4-mapped IPv6
 * address is judged as the IPv4 address it carries, so a caller cannot dodge a
 * v4 range by spelling the same address `::ffff:…`. IPv4 and IPv6 addresses are
 * only matched against networks of their own family.
 */
export function inCidr(ip: string, cidr: string): boolean {
  const [network, bitsText] = cidr.split("/");
  const bits = Number(bitsText);
  if (!network || !Number.isInteger(bits)) return false;

  const bare = unbracket(ip.trim());
  const kind = net.isIP(bare);

  if (kind === 4) {
    const value = ipv4ToInt(bare);
    const base = ipv4ToInt(network);
    if (value === null || base === null || bits < 0 || bits > 32) return false;
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return ((value & mask) >>> 0) === ((base & mask) >>> 0);
  }

  if (kind === 6) {
    const groups = ipv6Groups(bare);
    if (!groups) return false;
    // An IPv4-mapped address (`::ffff:104.16.0.1`) *is* the IPv4 address it
    // carries, so it is matched against an IPv4 network — otherwise one address
    // would fall outside a range just because of how it was spelled.
    if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
      if (bits < 0 || bits > 32) return false;
      const value = groups[6] * 65536 + groups[7];
      const base = ipv4ToInt(network);
      if (base === null) return false;
      const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
      return ((value & mask) >>> 0) === ((base & mask) >>> 0);
    }
    const base = ipv6Groups(network);
    if (!base || bits < 0 || bits > 128) return false;
    return prefixMatches(groups, base, bits);
  }

  return false;
}

/** True when `ip` is inside any of these networks. */
export function inAnyCidr(ip: string, cidrs: readonly string[]): boolean {
  return cidrs.some((cidr) => inCidr(ip, cidr));
}

/**
 * True when `ip` is a literal address that is not globally routable. A hostname
 * (or anything unparseable) is not an address, so it answers false — resolve it
 * with {@link resolvePublicHost} first.
 */
export function isPrivateAddress(ip: string): boolean {
  const bare = unbracket(ip);
  const kind = net.isIP(bare);
  if (kind === 4) {
    const value = ipv4ToInt(bare);
    return value === null || ipv4Blocked(value);
  }
  if (kind === 6) {
    const groups = ipv6Groups(bare);
    return groups === null || ipv6Blocked(groups);
  }
  return false;
}

/** Names that are local by definition, whatever DNS would answer. */
const LOCAL_NAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata.google.internal",
]);

/** True for a literal private address or a name that only ever means "here". */
export function isBlockedHost(host: string): boolean {
  const bare = canonicalHost(host);
  if (!bare) return true;
  if (net.isIP(bare) !== 0) return isPrivateAddress(bare);
  if (bare === "localhost" || bare.endsWith(".localhost")) return true;
  return LOCAL_NAMES.has(bare);
}

function privateMessage(host: string): string {
  return `“${host}” is on a private or local network, so the panel will not connect to it.`;
}

/* ---------------------------------------------------------------------------
 * Checks
 * ------------------------------------------------------------------------ */

/**
 * Structure only: absolute http(s), a host, and no embedded credentials. No DNS
 * — safe to call from a synchronous path.
 */
export function parseHttpUrl(raw: unknown): Guard<URL> {
  if (typeof raw !== "string") return fail("input", "Enter a URL.");
  const value = raw.trim();
  if (!value) return fail("input", "Enter a URL.");
  if (value.length > 1000) return fail("input", "That URL is too long.");

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return fail("parse", "That is not a valid URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return fail("protocol", "Only http(s) URLs are allowed.");
  }
  if (!url.hostname) return fail("parse", "That URL has no host.");
  if (url.username || url.password) {
    return fail("credentials", "Remove the login from that URL.");
  }
  return { ok: true, value: url };
}

export type PublicHost = { host: string; addresses: string[] };

/**
 * Resolve a hostname (or accept a literal IP) and refuse it unless it is public.
 *
 * The returned `addresses` are the ones that passed, so a caller that is about
 * to make a connection can pin the validated address instead of resolving a
 * second time.
 */
export async function resolvePublicHost(raw: string): Promise<Guard<PublicHost>> {
  const host = canonicalHost(raw);
  if (!host) return fail("input", "Enter a host.");
  if (host.length > 253) return fail("input", "That host is too long.");

  if (net.isIP(host) !== 0) {
    if (isPrivateAddress(host)) return fail("private", privateMessage(host));
    return { ok: true, value: { host, addresses: [host] } };
  }
  if (isBlockedHost(host)) return fail("private", privateMessage(host));

  let rows: { address: string; family: number }[];
  try {
    rows = await dns.lookup(host, { all: true, verbatim: true });
  } catch {
    return fail("dns", `Could not resolve “${host}”.`);
  }
  if (rows.length === 0) return fail("dns", `Could not resolve “${host}”.`);

  const addresses = rows.map((row) => row.address);
  // Every answer has to be public. A name that returns one routable and one
  // private address (split-horizon DNS, a rebinding trick) is refused rather
  // than gambled on, since the fetcher picks its own address.
  const bad = addresses.find((address) => isPrivateAddress(address));
  if (bad) {
    return fail("private", `“${host}” resolves to ${bad}, which is on a private or local network.`);
  }
  return { ok: true, value: { host, addresses } };
}

/** Structure + addresses. Use this before any fetch of a user-supplied URL. */
export async function assertPublicHttpUrl(raw: unknown): Promise<Guard<URL>> {
  const parsed = parseHttpUrl(raw);
  if (!parsed.ok) return parsed;
  const resolved = await resolvePublicHost(parsed.value.hostname);
  if (!resolved.ok) return resolved;
  return parsed;
}

/** Same, for a host that will be dialled over TCP rather than fetched. */
export async function assertPublicHost(raw: string): Promise<Guard<PublicHost>> {
  return resolvePublicHost(raw);
}
