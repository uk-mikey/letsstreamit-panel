import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { scheduleICal, stationShows } from "@/lib/schedule";

/** Weekly schedule as an iCal feed (F6) — subscribable in any calendar app. */
export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const rows = await db().select().from(stations).where(eq(stations.id, id)).limit(1);
  const st = rows[0];
  if (!st) return Response.json({ error: "Station not found." }, { status: 404 });

  const list = await stationShows(st.id);
  const body = scheduleICal(st.name, list);
  return new Response(body, {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": `inline; filename="${(st.slug || st.id).replace(/[^\w-]/g, "")}.ics"`,
      "Cache-Control": "public, max-age=300",
    },
  });
}
