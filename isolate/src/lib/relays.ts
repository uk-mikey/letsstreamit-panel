import net from "node:net";
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "./db";
import { resolvePublicHost } from "./net-guard";
import { stationRelays } from "./schema";
import type { StationRow } from "./types";

/**
 * Relay nodes (feature 14) — extra Icecast servers that mirror your station so
 * listeners connect to the nearest/surplus capacity instead of the origin.
 *
 * The origin's generated Icecast config accepts relay pulls with the `relay`
 * user (see streams.ts, where the password is derived from the station), and
 * the snippet below is exactly what the operator pastes into the *remote*
 * node's icecast.xml. Status checks are a plain TCP connect — no dependencies.
 */

export type RelayRow = typeof stationRelays.$inferSelect;

/** Deterministic relay password for a station (no extra column needed). */
export function relayPassword(st: Pick<StationRow, "id" | "sourcePassword">): string {
  return createHash("sha256").update(`relay:${st.id}:${st.sourcePassword}`).digest("hex").slice(0, 20);
}

/** icecast.xml `<relay>` block for a remote node mirroring this station. */
export function relayXml(
  relay: { host: string; port: number; mount: string },
  st: Pick<StationRow, "name" | "mount" | "slug" | "id">,
  originHost: string,
  originPort: number,
  password: string
): string {
  const localMount = relay.mount || st.mount || "/stream";
  return [
    "<relay>",
    `    <server>${originHost}</server>`,
    `    <port>${originPort}</port>`,
    `    <mount>${st.mount}</mount>`,
    `    <local-mount>${localMount}</local-mount>`,
    "    <relay-shoutcast-metadata>0</relay-shoutcast-metadata>",
    "    <username>relay</username>",
    `    <password>${password}</password>`,
    "    <on-demand>0</on-demand>",
    "</relay>",
  ].join("\n");
}

/** Full config guidance for the operator setting up a relay box. */
export function relayInstructions(
  relay: { host: string; port: number; mount: string },
  st: Pick<StationRow, "name" | "mount" | "slug" | "id">,
  originHost: string,
  originPort: number,
  password: string
): string {
  const mount = relay.mount || st.mount || "/stream";
  return [
    `# Relay "${st.name}" on ${relay.host}`,
    `# 1. Install Icecast2 on ${relay.host} and open port ${relay.port}.`,
    `# 2. Add this block inside the <icecast> section of its icecast.xml:`,
    relayXml(relay, st, originHost, originPort, password),
    `# 3. Restart Icecast there. Listeners tune in at:`,
    `#    http://${relay.host}:${relay.port}${mount}`,
  ].join("\n");
}

/**
 * TCP reachability check for a relay node.
 *
 * The host comes from the relay form, so it is validated here as well as on
 * write: a private address is reported as unreachable rather than dialled (a
 * TCP connect to an arbitrary internal host:port is a port scanner). The probe
 * connects to the address that was just validated, so a DNS answer that changes
 * between the check and the connect cannot slip through either.
 */
export async function probeRelay(host: string, port: number, timeoutMs = 2500): Promise<boolean> {
  const resolved = await resolvePublicHost(host);
  if (!resolved.ok) return false;
  const address = resolved.value.addresses[0];
  return new Promise((resolve) => {
    const socket = net.connect({ host: address, port });
    const done = (ok: boolean) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
  });
}

export async function listRelays(stationId: string): Promise<RelayRow[]> {
  return await db().select().from(stationRelays).where(eq(stationRelays.stationId, stationId));
}

/** Re-check every relay's TCP reachability and persist the result. */
export async function refreshRelayStatus(stationId: string): Promise<void> {
  const relays = await listRelays(stationId);
  for (const relay of relays) {
    const up = await probeRelay(relay.host, relay.port);
    await db()
      .update(stationRelays)
      .set({ status: up ? "up" : "down", lastCheckedAt: new Date() })
      .where(eq(stationRelays.id, relay.id));
  }
}
