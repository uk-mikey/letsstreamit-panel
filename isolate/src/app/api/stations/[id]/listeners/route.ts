import { NextRequest } from "next/server";
import { isResponse } from "@/lib/auth";
import { requireStationApi } from "@/lib/stations";
import { listenerMapData } from "@/lib/listener-map";

/**
 * Live listener geography for one station — what the dashboard's map card polls
 * every 20 seconds.
 *
 * The queries and the payload live in src/lib/listener-map.ts, because the
 * station's public page shows the same map: there the data is read on the
 * server for the page itself, while this route is the *dashboard's* door and is
 * gated by the station's own access check — an owner, a DJ on that station or an
 * admin. Nobody unauthenticated can watch a station's audience through here.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id);
  if (isResponse(access)) return access;
  const { st } = access;

  const asked = Number(new URL(req.url).searchParams.get("hours") || 24);
  const hours = Math.min(Math.max(Number.isFinite(asked) ? asked : 24, 1), 168);

  return Response.json(await listenerMapData(st, hours), {
    headers: { "cache-control": "no-store" },
  });
}
