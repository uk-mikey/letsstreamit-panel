import { NextRequest } from "next/server";
import { desc, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { listenerStats, stations } from "@/lib/schema";
import { statusBadgeSvg } from "@/lib/station-status";

export const dynamic = "force-dynamic";

/**
 * Headers every badge response carries. The SVG is served as a document a
 * browser may open directly, so it gets the tightest possible policy: nothing it
 * contains can load or run anything. `Cross-Origin-Resource-Policy: cross-origin`
 * is what lets a station embed it from its own domain.
 */
const SVG_HEADERS = {
  "Content-Type": "image/svg+xml; charset=utf-8",
  "Content-Security-Policy": "default-src 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "cross-origin",
  "Access-Control-Allow-Origin": "*",
  "Cache-Control": "public, max-age=60, s-maxage=60",
};

/**
 * The station's status badge, as SVG (src/lib/station-status.ts).
 *
 * Public and embeddable: a station puts
 *   <img src="https://panel/api/stations/<id>/badge" alt="On air">
 * on its own site and the badge follows whether the engine is running. One
 * minute of cache is short enough to be current and long enough that a busy page
 * does not hammer the panel.
 */
export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const uuid = /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(id);
  const rows = await db()
    .select({ id: stations.id, name: stations.name, status: stations.status, accent: stations.accent, slug: stations.slug })
    .from(stations)
    .where(uuid ? eq(stations.id, id) : eq(stations.slug, id))
    .limit(1);
  const st = rows[0];
  if (!st) {
    return new Response(statusBadgeSvg({ live: false, name: "Station not found" }), {
      status: 404,
      headers: SVG_HEADERS,
    });
  }
  const latest = await db()
    .select({ listeners: listenerStats.listeners })
    .from(listenerStats)
    .where(eq(listenerStats.stationId, st.id))
    .orderBy(desc(listenerStats.ts))
    .limit(1);

  return new Response(
    statusBadgeSvg({
      name: st.name,
      live: st.status === "running",
      listeners: latest[0]?.listeners ?? null,
      accent: st.accent,
    }),
    { headers: SVG_HEADERS }
  );
}
