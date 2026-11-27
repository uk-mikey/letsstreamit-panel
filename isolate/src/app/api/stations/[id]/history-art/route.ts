import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { searchRecording } from "@/lib/musicbrainz";
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
 const { id } = await ctx.params; const [st] = await db().select({ id: stations.id }).from(stations).where(eq(stations.id, id)).limit(1);
 if (!st) return Response.json({ error: "Station not found." }, { status: 404 });
 const q = new URL(req.url).searchParams, title = q.get("title") || "", artist = q.get("artist") || "";
 if (!title || title.length > 200 || artist.length > 120) return Response.json({ error: "Invalid track." }, { status: 400 });
 try { const match = await searchRecording(artist, title); return Response.json({ artwork: match?.artwork || null, url: match?.url || null }, { headers: { "Cache-Control": "public, max-age=3600" } }); }
 catch { return Response.json({ artwork: null, url: null }, { status: 503 }); }
}
