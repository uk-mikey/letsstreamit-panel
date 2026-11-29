import { NextRequest } from "next/server";
import { and, desc, eq, isNotNull } from "drizzle-orm";
import { db } from "@/lib/db";
import { recordings } from "@/lib/schema";
import { searchTranscripts, transcriptTerms } from "@/lib/transcript-search";

export const dynamic = "force-dynamic";

/**
 * GET /api/stations/<id>/transcripts?q=festival
 *
 * Search one station's transcripts. Public, because the episodes page that hosts
 * the search box is public and the transcripts are already published there —
 * this exposes a passage of text a listener could read on that page anyway, and
 * returns no audio, no file path and no other episode's metadata.
 *
 * Only finished transcripts are searched: a `pending` row has no text, and a
 * `failed` one would be an empty match with a misleading episode title.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const query = req.nextUrl.searchParams.get("q") ?? "";
  const terms = transcriptTerms(query);
  if (terms.length === 0) {
    return Response.json(
      { query, hits: [] },
      { headers: { "cache-control": "no-store" } }
    );
  }

  try {
    const rows = await db()
      .select({
        id: recordings.id,
        title: recordings.title,
        transcript: recordings.transcript,
      })
      .from(recordings)
      .where(and(eq(recordings.stationId, id), isNotNull(recordings.transcript)))
      // Newest first: the sort in searchTranscripts is stable, so the newest of
      // two equally good hits wins by arriving first.
      .orderBy(desc(recordings.createdAt))
      .limit(500);

    const hits = searchTranscripts(
      query,
      rows.map((row) => ({
        id: row.id,
        title: row.title ?? "Episode",
        transcript: row.transcript ?? "",
      }))
    );
    return Response.json({ query, hits }, { headers: { "cache-control": "no-store" } });
  } catch {
    // A station with no transcripts, or a database hiccup, is an empty result —
    // the search box then says nothing matched rather than failing the page.
    return Response.json({ query, hits: [] }, { headers: { "cache-control": "no-store" } });
  }
}
