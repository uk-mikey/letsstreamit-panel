import { NextRequest } from "next/server";
import path from "node:path";
import fs from "node:fs";
import { asc, eq } from "drizzle-orm";
import { isResponse } from "@/lib/auth";
import { requireStationApi } from "@/lib/stations";
import { db } from "@/lib/db";
import { mediaFiles } from "@/lib/schema";
import { mediaDir } from "@/lib/streams";
import { syncStationMedia } from "@/lib/search";
import { refreshRotationFor } from "@/lib/rotation";
import { normalizeAudio, transloaditConfigured } from "@/lib/transloadit";
import { parseTrackMeta, syncStationMediaWithDisk } from "@/lib/media-sync";
import { levelTrack, levellingAvailable } from "@/lib/loudness";
import {
  AUDIO_EXTENSIONS,
  AUDIO_EXTENSION_SET,
  MAX_UPLOAD_BYTES,
  checkAudioContent,
  checkMediaWrite,
  extensionOf,
  formatBytes,
  mediaBudget,
} from "@/lib/media-guard";

/** Multipart framing adds a little on top of the file itself. */
const FORM_OVERHEAD_BYTES = 1024 * 1024;

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  // The library is shared with the station's DJ crew.
  const access = await requireStationApi(id);
  if (isResponse(access)) return access;
  const st = access.st;

  // Files dropped in via FTP (or deleted behind our back) are reconciled here
  // so the manager shows what is really on disk.
  await syncStationMediaWithDisk(st.id);
  const files = await db()
    .select()
    .from(mediaFiles)
    .where(eq(mediaFiles.stationId, st.id))
    .orderBy(asc(mediaFiles.createdAt));
  // The library page shows how much of the station's quota is spoken for — its
  // own allocation when it has one, else the server-wide setting.
  const budget = await mediaBudget(mediaDir(st.id), st.diskQuotaMb);
  return Response.json({
    files,
    quota: {
      usedBytes: budget.usedBytes,
      limitBytes: budget.quotaBytes,
      freeBytes: budget.freeBytes,
      fileLimitBytes: MAX_UPLOAD_BYTES,
    },
  });
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id);
  if (isResponse(access)) return access;
  const st = access.st;

  // Reject an oversized body from its declared length *before* reading it:
  // `formData()` buffers the whole request, so an unbounded POST would be an
  // unbounded allocation before any of the checks below ever ran.
  const declared = Number(req.headers.get("content-length") || 0);
  if (Number.isFinite(declared) && declared > MAX_UPLOAD_BYTES + FORM_OVERHEAD_BYTES) {
    return Response.json({ error: `File exceeds the ${formatBytes(MAX_UPLOAD_BYTES)} limit.` }, { status: 413 });
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return Response.json({ error: "Expected multipart form data." }, { status: 400 });
  }
  const file = form.get("file");
  if (!(file instanceof File)) return Response.json({ error: "No file provided." }, { status: 400 });

  const ext = extensionOf(file.name);
  if (!AUDIO_EXTENSION_SET.has(ext)) {
    return Response.json(
      { error: `Unsupported file type "${ext || "?"}". Use: ${AUDIO_EXTENSIONS.join(", ")}` },
      { status: 400 }
    );
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    return Response.json({ error: `File exceeds the ${formatBytes(MAX_UPLOAD_BYTES)} limit.` }, { status: 413 });
  }

  const body = Buffer.from(await file.arrayBuffer());

  // An extension is a claim, not a fact: the bytes have to start with the
  // container the name promises before anything is written or indexed.
  const verdict = checkAudioContent(file.name, body.subarray(0, 64));
  if (!verdict.ok) return Response.json({ error: verdict.error }, { status: 400 });

  // Per-file cap, per-station quota and free space — all three, before a byte
  // reaches the disk.
  const room = await checkMediaWrite(mediaDir(st.id), body.length, st.diskQuotaMb);
  if (!room.ok) return Response.json({ error: room.error }, { status: room.status });

  try {
    const dir = mediaDir(st.id);
    const safeBase = path
      .basename(file.name, ext)
      .replace(/[^a-zA-Z0-9 _.-]/g, "")
      .slice(0, 80) || "track";
    let dest = path.join(/* turbopackIgnore: true */ dir, `${safeBase}${ext}`);
    let n = 1;
    while (fs.existsSync(/* turbopackIgnore: true */ dest)) {
      dest = path.join(dir, `${safeBase}-${n++}${ext}`);
    }
    fs.writeFileSync(dest, body);

    // Upload normalisation (feature 12): with Transloadit configured, run the
    // file through EBU R128 loudness normalisation and a standard 44.1 kHz stereo
    // MP3 before it enters the library. A failure keeps the original upload —
    // third-party processing must never cost someone their file.
    if (transloaditConfigured() && file.size <= 60 * 1024 * 1024) {
      const normalized = await normalizeAudio(dest);
      if (normalized.ok && normalized.audio && normalized.audio.length > 0) {
        const normDest = `${dest.replace(/\.[^.]+$/, "")}.mp3`;
        fs.writeFileSync(normDest, Buffer.from(normalized.audio));
        if (normDest !== dest) fs.rmSync(dest, { force: true });
        dest = normDest;
      }
    }

    // AutoDJ loudness levelling: with the station's `normalize` flag on, a
    // levelled copy is made and the library points at it, so the queue does not
    // jump between a −9 LUFS master and a −16 LUFS one. A failure keeps the
    // original upload — levelling must never cost someone their file.
    if (st.normalize && body.length <= 80 * 1024 * 1024 && levellingAvailable()) {
      const levelled = await levelTrack(dest, st.bitrate);
      if (levelled.ok && levelled.path) dest = levelled.path;
      else if (levelled.error) console.warn(`[media] loudness levelling skipped for ${safeBase}: ${levelled.error}`);
    }

    // metadata (best effort)
    const parsed = await parseTrackMeta(dest, safeBase);

    const [row] = await db()
      .insert(mediaFiles)
      .values({
        stationId: st.id,
        path: dest,
        title: parsed.title,
        artist: parsed.artist,
        duration: parsed.duration,
        isrc: parsed.isrc,
        bpm: parsed.bpm,
        musicalKey: parsed.musicalKey,
        sizeBytes: fs.existsSync(/* turbopackIgnore: true */ dest) ? fs.statSync(/* turbopackIgnore: true */ dest).size : file.size,
      })
      .returning();
    // Instant search (feature 5): keep the index in step with the library. A
    // failed sync is logged and retried by the scheduler's hourly reindex.
    void syncStationMedia(st.id).catch(() => {});
    // The rotation queue is a file the engine reads; a track that is not named
    // in it can never play. Refresh it now rather than at the next scheduler
    // tick, so a fresh upload reaches the AutoDJ immediately.
    void refreshRotationFor(st.id);
    return Response.json({ file: row }, { status: 201 });
  } catch (err) {
    console.error("[media] upload failed:", err);
    return Response.json({ error: "Upload failed." }, { status: 500 });
  }
}
