import { NextRequest } from "next/server";
import path from "node:path";
import fs from "node:fs";
import { Readable } from "node:stream";
import { and, eq } from "drizzle-orm";
import { isResponse } from "@/lib/auth";
import { requireStationApi } from "@/lib/stations";
import { db } from "@/lib/db";
import { mediaFiles } from "@/lib/schema";
import { MEDIA_ROOT, mediaDir } from "@/lib/streams";
import { writeMp3Tags } from "@/lib/mp3-tags";
import { recordAudit } from "@/lib/audit";

const MIME: Record<string, string> = {
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".opus": "audio/ogg",
  ".flac": "audio/flac",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".wav": "audio/wav",
};

/** Authenticated audio streaming for previews. */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string; fileId: string }> }) {
  const { id, fileId } = await ctx.params;
  const access = await requireStationApi(id);
  if (isResponse(access)) return access;
  const st = access.st;

  const rows = await db()
    .select()
    .from(mediaFiles)
    .where(and(eq(mediaFiles.id, fileId), eq(mediaFiles.stationId, st.id)))
    .limit(1);
  const file = rows[0];
  if (!file) return Response.json({ error: "File not found." }, { status: 404 });

  // path containment guard: file must live under the media root
  const resolved = path.resolve(file.path);
  if (!resolved.startsWith(path.resolve(MEDIA_ROOT) + path.sep) || !fs.existsSync(resolved)) {
    return Response.json({ error: "File missing on disk." }, { status: 404 });
  }

  const ext = path.extname(resolved).toLowerCase();
  const stat = fs.statSync(resolved);
  const mime = MIME[ext] || "application/octet-stream";

  const wantsDownload = req.nextUrl.searchParams.get("download") === "1";
  const extraHeaders: Record<string, string> = wantsDownload
    ? {
        "Content-Disposition": `attachment; filename="${path.basename(resolved).replace(/"/g, "")}"`,
      }
    : {};

  const range = req.headers.get("range");
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    if (m) {
      let start = m[1] ? parseInt(m[1], 10) : 0;
      let end = m[2] ? parseInt(m[2], 10) : stat.size - 1;
      if (start >= stat.size) start = stat.size - 1;
      if (end >= stat.size) end = stat.size - 1;
      if (start <= end) {
        const nodeStream = fs.createReadStream(resolved, { start, end });
        const stream = Readable.toWeb(nodeStream) as ReadableStream;
        return new Response(stream, {
          status: 206,
          headers: {
            "Content-Type": mime,
            "Content-Range": `bytes ${start}-${end}/${stat.size}`,
            "Content-Length": String(end - start + 1),
            "Accept-Ranges": "bytes",
            ...extraHeaders,
          },
        });
      }
    }
  }

  const nodeStream = fs.createReadStream(resolved);
  const stream = Readable.toWeb(nodeStream) as ReadableStream;
  return new Response(stream, {
    headers: {
      "Content-Type": mime,
      "Content-Length": String(stat.size),
      "Accept-Ranges": "bytes",
      ...extraHeaders,
    },
  });
}

/** Rename a track (edits display metadata kept in media_files). */
export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string; fileId: string }> }) {
  const { id, fileId } = await ctx.params;
  const access = await requireStationApi(id);
  if (isResponse(access)) return access;
  const st = access.st;

  let body: { title?: string; artist?: string; album?: string; artwork?: string; embedded?: boolean };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const patch: Partial<typeof mediaFiles.$inferInsert> = {};
  if (typeof body.title === "string") {
    const t = body.title.trim();
    if (t.length > 200) return Response.json({ error: "Title too long." }, { status: 400 });
    patch.title = t || null;
  }
  if (typeof body.artist === "string") {
    const a = body.artist.trim();
    if (a.length > 200) return Response.json({ error: "Artist too long." }, { status: 400 });
    patch.artist = a || null;
  }
  if (Object.keys(patch).length === 0) return Response.json({ error: "Nothing to update." }, { status: 400 });

  const rows = await db()
    .select()
    .from(mediaFiles)
    .where(and(eq(mediaFiles.id, fileId), eq(mediaFiles.stationId, st.id)))
    .limit(1);
  if (!rows[0]) return Response.json({ error: "File not found." }, { status: 404 });

  let album: string | undefined;
  if (body.embedded === true) {
    if ((body.album !== undefined && (typeof body.album !== "string" || body.album.length > 200)) || (body.artwork !== undefined && typeof body.artwork !== "string")) return Response.json({ error: "Invalid album or artwork." }, { status: 400 });
    try {
      const result = await writeMp3Tags(mediaDir(id), rows[0].path, { title: patch.title ?? rows[0].title ?? "", artist: patch.artist ?? rows[0].artist ?? "", album: body.album?.trim(), artwork: body.artwork });
      album = result.album; patch.sizeBytes = result.sizeBytes;
    } catch (e) { return Response.json({ error: (e as Error).message }, { status: 400 }); }
  }
  const [updated] = await db().update(mediaFiles).set(patch).where(and(eq(mediaFiles.id, fileId), eq(mediaFiles.stationId, id))).returning();
  return Response.json({ file: { ...updated, ...(album !== undefined ? { album } : {}) } });
}

export async function DELETE(_req: NextRequest, ctx: { params: Promise<{ id: string; fileId: string }> }) {
  const { id, fileId } = await ctx.params;
  const access = await requireStationApi(id);
  if (isResponse(access)) return access;
  const st = access.st;

  const rows = await db()
    .select()
    .from(mediaFiles)
    .where(and(eq(mediaFiles.id, fileId), eq(mediaFiles.stationId, st.id)))
    .limit(1);
  const file = rows[0];
  if (!file) return Response.json({ error: "File not found." }, { status: 404 });

  await db().delete(mediaFiles).where(eq(mediaFiles.id, file.id));
  try {
    fs.rmSync(file.path, { force: true });
  } catch {
    /* best effort */
  }
  await recordAudit({
    stationId: st.id,
    actorId: access.user.id,
    actorName: access.user.name || access.user.email,
    action: "media.delete",
    detail: `Deleted ${file.title || file.path}.`,
  });
  return Response.json({ ok: true });
}
