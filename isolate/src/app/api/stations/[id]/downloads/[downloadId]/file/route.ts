import fs from "node:fs";
import { Readable } from "node:stream";
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { getCurrentUser } from "@/lib/auth";
import { bumpDownloadCount, getDownload } from "@/lib/downloads";
import { extensionOf } from "@/lib/media-guard";

export const dynamic = "force-dynamic";

/**
 * Serve one uploaded mix as a download.
 *
 * The only gate between a hidden mix and a listener, so it is checked here and
 * not only in the UI: a hidden row is a 404 for everyone except the station's
 * owner and an admin. The response is an attachment with a sanitised filename
 * and `nosniff`, because the name is user-supplied — it must not be able to
 * pretend to be HTML. Range requests are supported so a big mix can be resumed.
 */

const MIME: Record<string, string> = {
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".opus": "audio/ogg",
  ".flac": "audio/flac",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
};

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ id: string; downloadId: string }> }
) {
  const { id, downloadId } = await ctx.params;
  const stRows = await db().select().from(stations).where(eq(stations.id, id)).limit(1);
  const st = stRows[0];
  if (!st) return Response.json({ error: "Station not found." }, { status: 404 });

  const row = await getDownload(downloadId);
  if (!row || row.stationId !== st.id) {
    return Response.json({ error: "Upload not found." }, { status: 404 });
  }

  if (row.status !== "visible") {
    const viewer = await getCurrentUser();
    const maySee = !!viewer && (viewer.role === "admin" || viewer.id === st.userId);
    if (!maySee) return Response.json({ error: "Upload not found." }, { status: 404 });
  }

  if (!fs.existsSync(row.filePath)) {
    return Response.json({ error: "The file is missing on disk." }, { status: 404 });
  }

  const stat = fs.statSync(row.filePath);
  const headers: Record<string, string> = {
    "Content-Type": MIME[extensionOf(row.fileName)] ?? "application/octet-stream",
    "Content-Disposition": `attachment; filename="${row.fileName.replace(/["\\]/g, "")}"`,
    "X-Content-Type-Options": "nosniff",
    // Visibility depends on who is asking, so never let a cache answer for
    // somebody else.
    "Cache-Control": "private, max-age=0, must-revalidate",
    "Accept-Ranges": "bytes",
  };

  const range = req.headers.get("range");
  if (range) {
    const match = /bytes=(\d*)-(\d*)/.exec(range);
    const start = match?.[1] ? Number(match[1]) : 0;
    const end = match?.[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1;
    if (!Number.isFinite(start) || start >= stat.size || start > end) {
      return new Response(null, {
        status: 416,
        headers: { "Content-Range": `bytes */${stat.size}` },
      });
    }
    headers["Content-Range"] = `bytes ${start}-${end}/${stat.size}`;
    headers["Content-Length"] = String(end - start + 1);
    const stream = Readable.toWeb(fs.createReadStream(row.filePath, { start, end })) as ReadableStream<Uint8Array>;
    return new Response(stream, { status: 206, headers });
  }

  headers["Content-Length"] = String(stat.size);
  const stream = Readable.toWeb(fs.createReadStream(row.filePath)) as ReadableStream<Uint8Array>;
  void bumpDownloadCount(row.id);
  return new Response(stream, { status: 200, headers });
}
