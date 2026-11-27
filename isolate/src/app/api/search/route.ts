import { and, eq, ilike, or, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { mediaFiles, stations } from "@/lib/schema";
import { searchConfigured, searchMedia, searchStations } from "@/lib/search";
import { capture } from "@/lib/analytics";

/**
 * Search (feature 5). One endpoint for the station directory and the media
 * library: Meilisearch answers when it is configured, and the same query falls
 * back to Postgres `ILIKE` when it is not — so search never 500s because a
 * third-party service is down.
 *
 *   GET /api/search?q=daft&limit=20
 *   GET /api/search?q=night&stationId=<uuid>   (media within one station)
 */
export const dynamic = "force-dynamic";

const MAX = 50;

export async function GET(req: Request) {
  const url = new URL(req.url);
  const query = (url.searchParams.get("q") ?? "").trim().slice(0, 80);
  const stationId = url.searchParams.get("stationId");
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 20, 1), MAX);

  if (query.length < 2) {
    return Response.json({ provider: "none", q: query, stations: [], media: [], error: "Type at least two characters." });
  }

  // Media library mode: one station's files.
  if (stationId) {
    const hits = searchConfigured() ? await searchMedia(stationId, query, limit) : null;
    if (hits) {
      void capture("search_performed", `station:${stationId}`, { scope: "media", provider: "meilisearch" });
      return Response.json({ provider: "meilisearch", q: query, stations: [], media: hits });
    }
    const rows = await db()
      .select({ id: mediaFiles.id, title: mediaFiles.title, artist: mediaFiles.artist, path: mediaFiles.path })
      .from(mediaFiles)
      .where(
        and(
          eq(mediaFiles.stationId, stationId),
          or(
            ilike(mediaFiles.title, `%${query}%`),
            ilike(mediaFiles.artist, `%${query}%`),
            ilike(mediaFiles.path, `%${query}%`)
          )
        )
      )
      .limit(limit);
    void capture("search_performed", `station:${stationId}`, { scope: "media", provider: "postgres" });
    return Response.json({
      provider: "postgres",
      q: query,
      stations: [],
      media: rows.map((r) => ({
        id: r.id,
        title: r.title ?? (r.path.split("/").pop() ?? ""),
        artist: r.artist ?? "",
      })),
    });
  }

  // Directory mode: stations.
  const hits = searchConfigured() ? await searchStations(query, limit) : null;
  if (hits) {
    const ids = hits.map((h) => h.id);
    const rows = ids.length
      ? await db()
          .select({
            id: stations.id,
            name: stations.name,
            slug: stations.slug,
            genre: stations.genre,
            tagline: stations.tagline,
            engine: stations.engine,
            kind: stations.kind,
            status: stations.status,
          })
          .from(stations)
          .where(sql`${stations.id} = any(${ids})`)
      : [];
    // Keep Meilisearch's relevance order rather than the database's.
    const byId = new Map(rows.map((r) => [r.id, r]));
    void capture("search_performed", "visitor", { scope: "stations", provider: "meilisearch" });
    return Response.json({
      provider: "meilisearch",
      q: query,
      stations: ids.map((id) => byId.get(id)).filter(Boolean),
      media: [],
    });
  }

  const rows = await db()
    .select({
      id: stations.id,
      name: stations.name,
      slug: stations.slug,
      genre: stations.genre,
      tagline: stations.tagline,
      engine: stations.engine,
      kind: stations.kind,
      status: stations.status,
    })
    .from(stations)
    .where(
      or(
        ilike(stations.name, `%${query}%`),
        ilike(stations.genre, `%${query}%`),
        ilike(stations.tagline, `%${query}%`)
      )
    )
    .orderBy(sql`case when ${stations.status} = 'running' then 0 else 1 end`, stations.name)
    .limit(limit);
  void capture("search_performed", "visitor", { scope: "stations", provider: "postgres" });
  return Response.json({ provider: "postgres", q: query, stations: rows, media: [] });
}
