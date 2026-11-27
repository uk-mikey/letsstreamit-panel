import path from "node:path";
import fs from "node:fs";
import { Readable } from "node:stream";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { MEDIA_ROOT } from "@/lib/streams";

/**
 * Public (unauthenticated) brand assets for landing pages and embeds:
 *   /api/stations/[id]/asset/logo
 *   /api/stations/[id]/asset/background
 */

const MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string; kind: string }> }) {
  const { id, kind } = await ctx.params;
  if (kind !== "logo" && kind !== "background") {
    return Response.json({ error: "Not found." }, { status: 404 });
  }

  const rows = await db().select().from(stations).where(eq(stations.id, id)).limit(1);
  const st = rows[0];
  if (!st) return Response.json({ error: "Not found." }, { status: 404 });

  const file = kind === "logo" ? st.logoPath : st.backgroundPath;
  if (!file) return Response.json({ error: "Not found." }, { status: 404 });

  const resolved = path.resolve(file);
  if (!resolved.startsWith(path.resolve(MEDIA_ROOT) + path.sep) || !fs.existsSync(resolved)) {
    return Response.json({ error: "Not found." }, { status: 404 });
  }

  const ext = path.extname(resolved).toLowerCase();
  const mime = MIME[ext] || "application/octet-stream";
  const stat = fs.statSync(resolved);
  const nodeStream = fs.createReadStream(resolved);
  const stream = Readable.toWeb(nodeStream) as ReadableStream;
  return new Response(stream, {
    headers: {
      "Content-Type": mime,
      "Content-Length": String(stat.size),
      "Cache-Control": "public, max-age=300",
    },
  });
}
