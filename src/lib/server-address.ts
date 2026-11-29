/**
 * This server's public address, for links that must not ride DNS.
 *
 * The status page's `IP:port` links, the FTP upload-folder host and the uptime
 * monitor targets all need the address the box itself answers on, not the
 * panel's hostname: a domain can be proxied, or simply not answer on an engine
 * port. Resolution is public_ip → the box's own globally routable IPv4 → the
 * caller's fallback (the request host for page links, loopback for FTP).
 * domain_name is deliberately ignored.
 *
 * This lives apart from src/lib/status.ts so the FTP server — which only needs
 * an address — does not import the status layer's database snapshot, uptime
 * client and abuse counters.
 */
import net from "node:net";
import os from "node:os";
import { getSettings } from "./settings";
import { isPrivateAddress } from "./net-guard";

/**
 * The first globally routable IPv4 in `entries`, "" when there is none.
 *
 * A kernel lists loopback and container bridges beside the public interface
 * (`172.17.0.1` for docker0, for one), so the first address is not good enough —
 * private ones are skipped. Without a global IPv4 the caller falls back rather
 * than advertising an address nothing outside can reach.
 */
export function pickPublicIPv4(
  entries: Iterable<{ address: string; family: string; internal: boolean } | undefined>
): string {
  for (const entry of entries) {
    if (!entry || entry.internal || entry.family !== "IPv4") continue;
    if (isPrivateAddress(entry.address)) continue;
    return entry.address;
  }
  return "";
}

/**
 * This server's public address: the public_ip setting when it holds an address,
 * else the box's own globally routable IPv4, else `fallback`.
 *
 * A database that is down is not a reason to fail: the setting read is skipped
 * and the interface is still readable, so an outage page renders.
 */
export async function serverAddress(fallback = "localhost"): Promise<string> {
  try {
    const cfg = await getSettings(["public_ip"]);
    const ip = (cfg.public_ip || "").trim();
    // Only a literal address is usable here; older installs can hold a domain
    // name in this key, and that is exactly what must not reach the URL.
    if (net.isIP(ip)) return ip;
  } catch {
    // The status page must still render when the database is down.
  }
  const own = pickPublicIPv4(Object.values(os.networkInterfaces()).flat());
  return own || fallback;
}

/**
 * `serverAddress` for a page: the last resort is the request host without its
 * port, so a database-down panel still has an address to show.
 */
export async function serverIp(requestHost?: string | null): Promise<string> {
  return serverAddress((requestHost || "localhost").split(":")[0]);
}
