import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { searchRecording } from "@/lib/musicbrainz";
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
 const { id } = await ctx.params; const [st] = await db().select({ id: stations.id }).from(stations).where(eq(stations.id, id)).limit(1);
 if (!st) return new Response(null, { status: 404 });
 const q = new URL(req.url).searchParams, title = q.get("title") || "", artist = q.get("artist") || "";
 if (!title || title.length > 200 || artist.length > 120) return new Response(null, { status: 400 });
 try {
  const match = await searchRecording(artist, title);
  if (!match?.artwork || !/^https:\/\/coverartarchive\.org\/release\/[0-9a-f-]+\/front-500$/.test(match.artwork)) return new Response(null, { status: 404 });
  const response = await fetch(match.artwork, { signal: AbortSignal.timeout(5000) });
  if (!response.ok || !response.body || !/^image\//.test(response.headers.get("content-type") || "")) { await response.body?.cancel(); return new Response(null, { status: 404 }); }
  const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
  try { for (;;) { const { value, done } = await reader.read(); if (done) break; size += value.length; if (size > 2 * 1024 * 1024) throw new Error("Cover too large"); chunks.push(value); } } finally { await reader.cancel(); }
  return new Response(Buffer.concat(chunks), { headers: { "Content-Type": response.headers.get("content-type")!, "Cache-Control": "public, max-age=3600", "X-Content-Type-Options": "nosniff" } });
 } catch { return new Response(null, { status: 503 }); }
}
