import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { publicHost } from "@/lib/settings";
import { playlistFor, tuneInFor } from "@/lib/tune-in";

/**
 * Public tune-in API for a single station — the one link a player, a website or
 * a listener needs. Resolves by station id **or** slug, needs no session, and
 * sends CORS headers so a third-party page can read it.
 *
 *   GET /api/stations/<id-or-slug>/tune-in              → JSON (all links)
 *   GET /api/stations/<id-or-slug>/tune-in?format=m3u   → #EXTM3U playlist
 */
export const dynamic = "force-dynamic";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Cache-Control": "no-store, no-cache",
};

// `stations.id` is a uuid column, so a slug must never reach that comparison:
// Postgres rejects the cast instead of returning no rows.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function byIdOrSlug(key: string) {
  if (UUID_RE.test(key)) {
    const byId = await db().select().from(stations).where(eq(stations.id, key)).limit(1);
    if (byId[0]) return byId[0];
  }
  const bySlug = await db().select().from(stations).where(eq(stations.slug, key)).limit(1);
  return bySlug[0] ?? null;
}

function fileName(st: { slug: string | null; name: string }): string {
  const base = (st.slug || st.name || "station")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return base || "station";
}

export async function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: { ...CORS, "Access-Control-Allow-Methods": "GET, OPTIONS" },
  });
}

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const url = new URL(req.url);
  const st = await byIdOrSlug(id);
  if (!st) return Response.json({ error: "Station not found." }, { status: 404, headers: CORS });

  const requestHost = req.headers.get("x-forwarded-host") || req.headers.get("host") || "localhost";
  const proto = req.headers.get("x-forwarded-proto") || "http";
  // `probeTls` — a single station can afford the two-way check, so `tlsUrl` is
  // only present when the listener really answers.
  const tune = await tuneInFor(st, {
    origin: `${proto}://${requestHost}`,
    bareHost: await publicHost(requestHost),
    probeTls: true,
  });

  const format = (url.searchParams.get("format") || "json").toLowerCase();
  if (format === "m3u" || format === "m3u8" || format === "playlist") {
    return new Response(playlistFor([tune]), {
      headers: {
        ...CORS,
        "Content-Type": "audio/x-mpegurl; charset=utf-8",
        "Content-Disposition": `inline; filename="${fileName(st)}.m3u"`,
      },
    });
  }
  if (format !== "json") {
    return Response.json(
      { error: "Unknown format. Use json (default), m3u or playlist." },
      { status: 400, headers: CORS }
    );
  }
  return Response.json(tune, { headers: CORS });
}
