import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { getCurrentUser, isResponse, requireUserApi } from "@/lib/auth";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { requireStationApi } from "@/lib/stations";
import {
  deleteDownload,
  listDownloads,
  saveUpload,
  setDownloadStatus,
  toDownloadView,
} from "@/lib/downloads";
import { MAX_DOWNLOAD_BYTES } from "@/lib/site-shared";
import { formatBytes } from "@/lib/media-guard";

/**
 * Listener mix uploads for a station's DJ website (src/lib/downloads.ts).
 *
 * GET    → the visible mixes (the owner and admins also see hidden ones).
 * POST   → upload one (signed in: any account, not just the owner).
 * PATCH  → owner hides or restores a mix, `{downloadId, status}`.
 * DELETE → owner removes a mix and its file, `?downloadId=…`.
 *
 * Uploading is open to any signed-in listener on purpose — "upload your mix" is
 * the feature — so the limits live in `saveUpload`: audio only, magic bytes
 * checked, per-file/per-uploader/per-station caps, and the station's own disk
 * budget. Moderation is a hide, not a delete, so a mistake is reversible.
 */

export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const rows = await db().select().from(stations).where(eq(stations.id, id)).limit(1);
  const st = rows[0];
  if (!st) return Response.json({ error: "Station not found." }, { status: 404 });

  const viewer = await getCurrentUser();
  const owner = !!viewer && (viewer.role === "admin" || viewer.id === st.userId);
  const downloads = await listDownloads(st.id, { owner });
  return Response.json({ downloads: downloads.map(toDownloadView) });
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;

  const { id } = await ctx.params;
  const rows = await db().select().from(stations).where(eq(stations.id, id)).limit(1);
  const st = rows[0];
  if (!st) return Response.json({ error: "Station not found." }, { status: 404 });

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return Response.json({ error: "Expected multipart form data." }, { status: 400 });
  }

  const file = form.get("file");
  if (!(file instanceof File)) {
    return Response.json({ error: "Choose a file to upload." }, { status: 400 });
  }
  // Refused on the declared length, before the body is buffered.
  if (file.size > MAX_DOWNLOAD_BYTES) {
    return Response.json(
      {
        error: `Mixes are limited to ${formatBytes(MAX_DOWNLOAD_BYTES)} (that file is ${formatBytes(file.size)}).`,
      },
      { status: 413 }
    );
  }

  const body = Buffer.from(await file.arrayBuffer());
  const result = await saveUpload({
    stationId: st.id,
    userId: user.id,
    uploaderName: user.name,
    title: String(form.get("title") || ""),
    description: String(form.get("description") || ""),
    fileName: file.name || "mix.mp3",
    head: new Uint8Array(body.subarray(0, 12)),
    body,
    // The mixes share the station's disk allocation, so they stop at the same
    // number the media library does.
    diskQuotaMb: st.diskQuotaMb,
  });
  if (!result.ok) return Response.json({ error: result.error }, { status: result.status });

  return Response.json({ ok: true, download: toDownloadView(result.row) }, { status: 201 });
}

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id, { owner: true });
  if (access instanceof Response) return access;

  let body: { downloadId?: string; status?: string };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  const downloadId = String(body.downloadId || "");
  const status = body.status === "hidden" ? "hidden" : body.status === "visible" ? "visible" : null;
  if (!downloadId) return Response.json({ error: "Missing downloadId." }, { status: 400 });
  if (!status) return Response.json({ error: "status must be visible or hidden." }, { status: 400 });

  const ok = await setDownloadStatus(access.st.id, downloadId, status);
  if (!ok) return Response.json({ error: "Upload not found." }, { status: 404 });
  return Response.json({ ok: true, status });
}

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id, { owner: true });
  if (access instanceof Response) return access;

  const downloadId = new URL(req.url).searchParams.get("downloadId") || "";
  if (!downloadId) return Response.json({ error: "Missing downloadId." }, { status: 400 });

  const ok = await deleteDownload(access.st.id, downloadId);
  if (!ok) return Response.json({ error: "Upload not found." }, { status: 404 });
  return Response.json({ ok: true });
}
