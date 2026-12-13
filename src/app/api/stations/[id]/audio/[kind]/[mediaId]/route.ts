import fs from "node:fs";
import { Readable } from "node:stream";
import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { clips, recordings, stations } from "@/lib/schema";

export const dynamic = "force-dynamic";

/**
 * Episode & clip audio (features 3/4/9) — streamed straight off disk with
 * Range support so players can seek. Only files belonging to the requested
 * station are served.
 */
export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ id: string; kind: string; mediaId: string }> }
) {
  const { id, kind, mediaId } = await ctx.params;
  const stRows = await db().select().from(stations).where(eq(stations.id, id)).limit(1);
  const st = stRows[0];
  if (!st) return Response.json({ error: "Station not found." }, { status: 404 });

  let filePath: string | null = null;
  if (kind === "recording") {
    const rows = await db()
      .select()
      .from(recordings)
      .where(and(eq(recordings.id, mediaId), eq(recordings.stationId, st.id)))
      .limit(1);
    filePath = rows[0]?.filePath ?? null;
  } else if (kind === "clip") {
    const rows = await db()
      .select()
      .from(clips)
      .where(and(eq(clips.id, mediaId), eq(clips.stationId, st.id)))
      .limit(1);
    filePath = rows[0]?.filePath ?? null;
  } else {
    return Response.json({ error: "Unknown audio kind." }, { status: 400 });
  }

  if (!filePath || !fs.existsSync(/* turbopackIgnore: true */ filePath)) {
    return Response.json({ error: "Audio not found." }, { status: 404 });
  }

  const stat = fs.statSync(/* turbopackIgnore: true */ filePath);
  const range = req.headers.get("range");
  const headers: Record<string, string> = {
    "Content-Type": "audio/mpeg",
    "Accept-Ranges": "bytes",
    "Cache-Control": "public, max-age=3600",
  };

  if (range) {
    const match = /bytes=(\d*)-(\d*)/.exec(range);
    const start = match?.[1] ? Number(match[1]) : 0;
    const end = match?.[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1;
    if (!Number.isFinite(start) || start >= stat.size || start > end) {
      return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${stat.size}` } });
    }
    headers["Content-Range"] = `bytes ${start}-${end}/${stat.size}`;
    headers["Content-Length"] = String(end - start + 1);
    const stream = Readable.toWeb(fs.createReadStream(/* turbopackIgnore: true */ filePath, { start, end })) as ReadableStream<Uint8Array>;
    return new Response(stream, { status: 206, headers });
  }

  headers["Content-Length"] = String(stat.size);
  const stream = Readable.toWeb(fs.createReadStream(/* turbopackIgnore: true */ filePath)) as ReadableStream<Uint8Array>;
  return new Response(stream, { status: 200, headers });
}
