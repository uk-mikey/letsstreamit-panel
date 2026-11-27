import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { isResponse, requireUserApi } from "@/lib/auth";
import { db } from "@/lib/db";
import { assertPublicHost } from "@/lib/net-guard";
import { stationRelays, stations } from "@/lib/schema";
import {
  listRelays,
  probeRelay,
  relayInstructions,
  relayPassword,
} from "@/lib/relays";
import { publicHost } from "@/lib/settings";

/**
 * Relay nodes (feature 14) — mirror this station on additional Icecast boxes.
 * The API hands the operator the exact `<relay>` block for the remote node and
 * tracks whether each relay is reachable.
 */
async function ownedStation(id: string) {
  const rows = await db().select().from(stations).where(eq(stations.id, id)).limit(1);
  return rows[0] ?? null;
}

/**
 * Relays are owner/admin-only (GET and PATCH included): the response carries
 * the station's derived relay password and each PATCH makes the server open a
 * TCP connection to a stored host:port. A user who is not on the station must
 * not be able to read either, so every verb goes through this check.
 */
function mayManageRelays(user: { id: string; role: string }, st: { userId: string }): boolean {
  return user.role === "admin" || user.id === st.userId;
}

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  const { id } = await ctx.params;
  const st = await ownedStation(id);
  if (!st) return Response.json({ error: "Station not found." }, { status: 404 });
  if (!mayManageRelays(user, st))
    return Response.json({ error: "Only the station owner can manage relays." }, { status: 403 });

  const relays = await listRelays(st.id);
  const host = await publicHost(req.headers.get("host"));
  const password = relayPassword(st);
  return Response.json({
    relays: relays.map((r) => ({
      id: r.id,
      name: r.name,
      host: r.host,
      port: r.port,
      mount: r.mount,
      status: r.status,
      lastCheckedAt: r.lastCheckedAt,
      instructions: relayInstructions(r, st, host, st.port, password),
    })),
    originHost: host,
    originPort: st.port,
  });
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  const { id } = await ctx.params;
  const st = await ownedStation(id);
  if (!st) return Response.json({ error: "Station not found." }, { status: 404 });
  if (!mayManageRelays(user, st)) {
    return Response.json({ error: "Only the station owner can add relays." }, { status: 403 });
  }

  let body: { name?: string; host?: string; port?: number; mount?: string };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const name = String(body.name || "").trim().slice(0, 60);
  const host = String(body.host || "").trim().slice(0, 200);
  const port = Math.floor(Number(body.port) || 8000);
  const mount = String(body.mount || st.mount || "/stream").trim().slice(0, 60);
  if (!name || !host) return Response.json({ error: "Relay name and host are required." }, { status: 400 });
  if (port < 1 || port > 65535) return Response.json({ error: "Port must be 1-65535." }, { status: 400 });
  if (!mount.startsWith("/")) return Response.json({ error: "Mount must start with /." }, { status: 400 });

  // A relay host is dialled by this server, so it has to be on the public
  // internet — no loopback, RFC1918 or metadata endpoint.
  const allowed = await assertPublicHost(host);
  if (!allowed.ok) return Response.json({ error: allowed.error }, { status: 400 });

  const up = await probeRelay(host, port);
  const [relay] = await db()
    .insert(stationRelays)
    .values({
      stationId: st.id,
      name,
      host,
      port,
      mount,
      password: relayPassword(st),
      status: up ? "up" : "down",
      lastCheckedAt: new Date(),
    })
    .returning();

  const publicName = await publicHost(req.headers.get("host"));
  return Response.json(
    {
      relay: {
        id: relay.id,
        name: relay.name,
        host: relay.host,
        port: relay.port,
        mount: relay.mount,
        status: relay.status,
        lastCheckedAt: relay.lastCheckedAt,
      },
      instructions: relayInstructions(relay, st, publicName, st.port, relayPassword(st)),
    },
    { status: 201 }
  );
}

/** Re-probe one relay (`?relayId=`) or all of them. */
export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  const { id } = await ctx.params;
  const st = await ownedStation(id);
  if (!st) return Response.json({ error: "Station not found." }, { status: 404 });
  if (!mayManageRelays(user, st))
    return Response.json({ error: "Only the station owner can manage relays." }, { status: 403 });

  const relayId = new URL(req.url).searchParams.get("relayId");
  const targets = relayId
    ? await db()
        .select()
        .from(stationRelays)
        .where(and(eq(stationRelays.id, relayId), eq(stationRelays.stationId, st.id)))
    : await listRelays(st.id);

  for (const relay of targets) {
    const up = await probeRelay(relay.host, relay.port);
    await db()
      .update(stationRelays)
      .set({ status: up ? "up" : "down", lastCheckedAt: new Date() })
      .where(eq(stationRelays.id, relay.id));
  }
  return Response.json({ checked: targets.length });
}

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  const { id } = await ctx.params;
  const st = await ownedStation(id);
  if (!st) return Response.json({ error: "Station not found." }, { status: 404 });
  if (!mayManageRelays(user, st)) {
    return Response.json({ error: "Only the station owner can remove relays." }, { status: 403 });
  }
  const relayId = new URL(req.url).searchParams.get("relayId");
  if (!relayId) return Response.json({ error: "Missing relayId." }, { status: 400 });
  await db()
    .delete(stationRelays)
    .where(and(eq(stationRelays.id, relayId), eq(stationRelays.stationId, st.id)));
  return Response.json({ ok: true });
}
