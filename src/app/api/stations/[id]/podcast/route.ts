import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { recentTracks } from "@/lib/history";
import { listRecordings } from "@/lib/recordings";
import { publicHost } from "@/lib/settings";

/**
 * Podcast RSS feed (F1) — the station's track history as a subscribable
 * podcast feed, so listeners can follow "what was played" in any podcast app.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const rows = await db().select().from(stations).where(eq(stations.id, id)).limit(1);
  const st = rows[0];
  if (!st) return Response.json({ error: "Station not found." }, { status: 404 });

  const tracks = await recentTracks(st.id, 50);
  const esc = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

  // Recorded shows (feature 3) become real podcast episodes with enclosures,
  // alongside the rolling "recently played" items.
  const episodes = await listRecordings(st.id, 50);
  const host = await publicHost(req.headers.get("host"));
  const baseUrl = `https://${host}`;
  const episodeItems = episodes
    .map((r) =>
      [
        "    <item>",
        `      <title>${esc(r.title)}</title>`,
        `      <description>${esc(r.summary || `Show recorded on ${esc(st.name)}`)}</description>`,
        `      <pubDate>${new Date(r.createdAt).toUTCString()}</pubDate>`,
        `      <guid isPermaLink="false">episode-${esc(r.id)}</guid>`,
        `      <enclosure url="${esc(`${baseUrl}/api/stations/${st.id}/audio/recording/${r.id}`)}" length="${r.sizeBytes}" type="audio/mpeg" />`,
        "    </item>",
      ].join("\n")
    )
    .join("\n");

  const items = tracks
    .map((t) => {
      const label = t.artist ? `${t.artist} — ${t.title}` : t.title;
      return [
        "    <item>",
        `      <title>${esc(label)}</title>`,
        `      <description>Played on ${esc(st.name)}</description>`,
        `      <pubDate>${new Date(t.startedAt).toUTCString()}</pubDate>`,
        `      <guid isPermaLink="false">${esc(t.id)}</guid>`,
        "    </item>",
      ].join("\n");
    })
    .join("\n");

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>${esc(st.name)} — Recently played</title>
    <link>${esc(st.tagline || st.name)}</link>
    <description>Track history for ${esc(st.name)}, updated automatically as the station plays.</description>
    <language>en</language>
${episodeItems}
${items}
  </channel>
</rss>
`;
  return new Response(xml, {
    headers: {
      "Content-Type": "application/rss+xml; charset=utf-8",
      "Cache-Control": "public, max-age=60",
    },
  });
}
