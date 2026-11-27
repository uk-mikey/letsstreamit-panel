import { NextRequest } from "next/server";
import path from "node:path";
import fs from "node:fs";
import { and, eq } from "drizzle-orm";
import { isResponse, requireUserApi } from "@/lib/auth";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { mediaDir } from "@/lib/streams";

/**
 * Upload (or clear) the station's public brand assets: profile image / background.
 * Files land in <media>/<station>/branding/ and are served by
 * /api/stations/[id]/asset/[kind] (public, no auth).
 */

const KINDS = new Set(["logo", "background"]);
const MIME_EXT: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
};
const MAX_BYTES = 5 * 1024 * 1024; // 5MB

async function ownedStation(id: string, userId: string, admin: boolean) {
  const rows = await db()
    .select()
    .from(stations)
    .where(admin ? eq(stations.id, id) : and(eq(stations.id, id), eq(stations.userId, userId)))
    .limit(1);
  return rows[0] ?? null;
}

function brandingDir(stationId: string): string {
  const dir = path.join(mediaDir(stationId), "branding");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  const { id } = await ctx.params;
  const st = await ownedStation(id, user.id, user.role === "admin");
  if (!st) return Response.json({ error: "Station not found." }, { status: 404 });

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return Response.json({ error: "Expected multipart form data." }, { status: 400 });
  }
  const kind = String(form.get("kind") || "");
  if (!KINDS.has(kind)) return Response.json({ error: "kind must be logo or background." }, { status: 400 });
  const file = form.get("file");
  if (!(file instanceof File)) return Response.json({ error: "No file provided." }, { status: 400 });

  const ext = MIME_EXT[file.type];
  if (!ext) {
    return Response.json(
      { error: `Unsupported image type "${file.type || "?"}". Use PNG, JPEG, WebP or GIF.` },
      { status: 400 }
    );
  }
  if (file.size > MAX_BYTES) return Response.json({ error: "Image exceeds the 5MB limit." }, { status: 413 });

  try {
    const dest = path.join(brandingDir(st.id), `${kind}${ext}`);
    fs.writeFileSync(dest, Buffer.from(await file.arrayBuffer()));
    const patch =
      kind === "logo"
        ? { logoPath: dest }
        : { backgroundPath: dest };
    const [row] = await db().update(stations).set(patch).where(eq(stations.id, st.id)).returning();
    return Response.json({ station: row });
  } catch (err) {
    console.error("[branding] upload failed:", err);
    return Response.json({ error: "Upload failed." }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  const { id } = await ctx.params;
  const st = await ownedStation(id, user.id, user.role === "admin");
  if (!st) return Response.json({ error: "Station not found." }, { status: 404 });

  const kind = new URL(req.url).searchParams.get("kind") || "";
  if (!KINDS.has(kind)) return Response.json({ error: "kind must be logo or background." }, { status: 400 });

  const current = kind === "logo" ? st.logoPath : st.backgroundPath;
  if (current) {
    try {
      fs.rmSync(current, { force: true });
    } catch {
      /* best effort */
    }
  }
  const patch = kind === "logo" ? { logoPath: null } : { backgroundPath: null };
  const [row] = await db().update(stations).set(patch).where(eq(stations.id, st.id)).returning();
  return Response.json({ station: row });
}
