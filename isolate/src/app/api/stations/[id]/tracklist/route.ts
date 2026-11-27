import { and, asc, eq, gte } from "drizzle-orm";
import { db } from "@/lib/db";
import { trackHistory } from "@/lib/schema";
import { requireStationApi } from "@/lib/stations";
import { tracklistCsv } from "@/lib/studio-shared";

export const dynamic = "force-dynamic";
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id);
  if (access instanceof Response) return access;
  const rows = await db().select({ startedAt: trackHistory.startedAt, artist: trackHistory.artist, title: trackHistory.title, source: trackHistory.source })
    .from(trackHistory)
    .where(and(eq(trackHistory.stationId, access.st.id), gte(trackHistory.startedAt, new Date(Date.now() - 7 * 86400000))))
    .orderBy(asc(trackHistory.startedAt), asc(trackHistory.id)).limit(10000);
  return new Response(tracklistCsv(rows), { headers: {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="tracklist-${access.st.id}.csv"`,
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  } });
}
