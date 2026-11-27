import { NextRequest } from "next/server";
import { desc, eq } from "drizzle-orm";
import { isResponse } from "@/lib/auth";
import { requireStationApi } from "@/lib/stations";
import { db } from "@/lib/db";
import { listenerStats } from "@/lib/schema";
import { stationStatus } from "@/lib/streams";
import { getNowPlaying } from "@/lib/nowplaying";

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id);
  if (isResponse(access)) return access;
  const { st } = access;

  const runtime = await stationStatus(st);
  const lastStats = await db()
    .select()
    .from(listenerStats)
    .where(eq(listenerStats.stationId, st.id))
    .orderBy(desc(listenerStats.ts))
    .limit(1);

  // Live on-air metadata straight from the engine (Icecast status-json.xsl /
  // Shoutcast stats, with the in-stream ICY fallback) so the broadcast
  // controls show what listeners actually hear.
  const nowPlaying = await getNowPlaying(st);

  return Response.json({
    id: st.id,
    status: runtime.engineRunning ? "running" : st.status === "running" ? "starting" : "stopped",
    engineRunning: runtime.engineRunning,
    autodjRunning: runtime.autodjRunning,
    autodjEnabled: st.autodjEnabled,
    listening: runtime.listening,
    nowPlaying,
    listeners: lastStats[0]?.listeners ?? 0,
    peak: lastStats[0]?.peak ?? 0,
    lastError: st.lastError,
    checkedAt: new Date().toISOString(),
  });
}
