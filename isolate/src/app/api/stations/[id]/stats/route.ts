import { NextRequest } from "next/server";
import { and, desc, eq, gte } from "drizzle-orm";
import { isResponse } from "@/lib/auth";
import { requireStationApi } from "@/lib/stations";
import { db } from "@/lib/db";
import { listenerStats } from "@/lib/schema";

/** Listener history for the last N hours (default 24). */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id);
  if (isResponse(access)) return access;
  const { st } = access;

  const hours = Number(new URL(req.url).searchParams.get("hours") || 24);
  const since = new Date(Date.now() - Math.min(Math.max(hours, 1), 168) * 60 * 60 * 1000);

  const stats = await db()
    .select({
      ts: listenerStats.ts,
      listeners: listenerStats.listeners,
      peak: listenerStats.peak,
    })
    .from(listenerStats)
    .where(and(eq(listenerStats.stationId, st.id), gte(listenerStats.ts, since)))
    .orderBy(listenerStats.ts)
    .limit(2000);

  const peakRow = await db()
    .select({ peak: listenerStats.peak })
    .from(listenerStats)
    .where(eq(listenerStats.stationId, st.id))
    .orderBy(desc(listenerStats.peak))
    .limit(1);

  return Response.json({
    stats,
    allTimePeak: peakRow[0]?.peak ?? 0,
  });
}
