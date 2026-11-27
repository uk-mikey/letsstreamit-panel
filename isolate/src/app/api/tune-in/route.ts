import { and, asc, eq, inArray, or, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { getCurrentUser } from "@/lib/auth";
import { crewStationIds } from "@/lib/crew";
import { publicHost } from "@/lib/settings";
import { playlistFor, tuneInFor } from "@/lib/tune-in";

/**
 * Panel-wide tune-in API — every station the caller may see, with its links.
 *
 *   GET /api/tune-in                 → JSON list (use it to build a directory or
 *                                      a player lineup in one request)
 *   GET /api/tune-in?format=m3u      → one #EXTM3U playlist with every station
 *   GET /api/tune-in?limit=200
 *
 * Anonymous callers see the stations that opted into the public directory (the
 * same rule as `/stations`). Signed-in callers also get their own stations and
 * the ones they are DJ crew on; admins get every station on the panel.
 */
export const dynamic = "force-dynamic";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Cache-Control": "no-store, no-cache",
};

const selected = {
  id: stations.id,
  name: stations.name,
  slug: stations.slug,
  engine: stations.engine,
  kind: stations.kind,
  mount: stations.mount,
  port: stations.port,
  bitrate: stations.bitrate,
  status: stations.status,
  maxListeners: stations.maxListeners,
};

export async function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: { ...CORS, "Access-Control-Allow-Methods": "GET, OPTIONS" },
  });
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 100, 1), 500);
  const user = await getCurrentUser();
  const crewIds = user ? await crewStationIds(user.id) : [];
  const where =
    user?.role === "admin"
      ? undefined
      : user
        ? or(
            eq(stations.directoryOptIn, true),
            eq(stations.userId, user.id),
            crewIds.length > 0 ? inArray(stations.id, crewIds) : undefined
          )
        : and(eq(stations.directoryOptIn, true));

  const rows = await db()
    .select(selected)
    .from(stations)
    .where(where)
    // On air first: whoever opens this is looking for something to play now.
    .orderBy(sql`case when ${stations.status} = 'running' then 0 else 1 end`, asc(stations.name))
    .limit(limit);

  const requestHost = req.headers.get("x-forwarded-host") || req.headers.get("host") || "localhost";
  const proto = req.headers.get("x-forwarded-proto") || "http";
  const origin = `${proto}://${requestHost}`;
  const bareHost = await publicHost(requestHost);

  // No TLS probing here — a list must stay one round trip per station, not two.
  const list = await Promise.all(rows.map((st) => tuneInFor(st, { origin, bareHost })));

  const format = (url.searchParams.get("format") || "json").toLowerCase();
  if (format === "m3u" || format === "m3u8" || format === "playlist") {
    return new Response(playlistFor(list), {
      headers: {
        ...CORS,
        "Content-Type": "audio/x-mpegurl; charset=utf-8",
        "Content-Disposition": 'inline; filename="letsstreamit-stations.m3u"',
      },
    });
  }
  if (format !== "json") {
    return Response.json(
      { error: "Unknown format. Use json (default), m3u or playlist." },
      { status: 400, headers: CORS }
    );
  }

  return Response.json(
    {
      origin,
      count: list.length,
      onAir: list.filter((t) => t.onAir).length,
      playlistUrl: `${origin}/api/tune-in?format=m3u`,
      stations: list,
    },
    { headers: CORS }
  );
}
