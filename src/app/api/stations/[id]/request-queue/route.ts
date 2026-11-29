import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { requestQueue } from "@/lib/request-eta";

/**
 * The approved request queue (public): what is waiting and roughly how long
 * until it airs. Only the track text, position and estimate are returned — the
 * requester's name and message stay in the dashboard, where the owner reads
 * them. `GET /api/stations/<id>/requests` remains the owner's view.
 */
export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const rows = await db().select({ id: stations.id }).from(stations).where(eq(stations.id, id)).limit(1);
  if (!rows[0]) return Response.json({ error: "Station not found." }, { status: 404 });

  const queue = await requestQueue(id);
  return Response.json(
    { ...queue, averageTrackSeconds: queue.averageTrackSeconds },
    { headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" } }
  );
}
