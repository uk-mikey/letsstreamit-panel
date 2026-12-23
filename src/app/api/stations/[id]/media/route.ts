import { NextRequest } from "next/server";
import path from "node:path";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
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
import { isCrossSiteCookieRequest, crossSiteRefusal } from "@/lib/api-origin";
import {
  MultipartParseError,
  readMultipartFile,
  type MultipartSink,
} from "@/lib/multipart-stream";
import {
  AUDIO_EXTENSIONS,
  AUDIO_EXTENSION_SET,
  MAX_UPLOAD_BYTES,
  UPLOAD_TEMP_PREFIX,
  UPLOAD_TEMP_SUFFIX,
  checkAudioContent,
  checkMediaBudget,
  extensionOf,
  formatBytes,
  markUploadTempActive,
  mediaBudget,
  unmarkUploadTempActive,
} from "@/lib/media-guard";

/** Multipart framing adds a little on top of the file itself. */
const FORM_OVERHEAD_BYTES = 1024 * 1024;

/** An expected refusal with the HTTP status and message the upload reports. */
class UploadError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
    this.name = "UploadError";
  }
}

/** Write a chunk in full; FileHandle.write may write less than asked. */
async function writeAll(handle: fs.promises.FileHandle, data: Uint8Array): Promise<void> {
  let offset = 0;
  while (offset < data.length) {
    const { bytesWritten } = await handle.write(data, offset, data.length - offset);
    if (bytesWritten <= 0) throw new Error("Could not write the upload to disk.");
    offset += bytesWritten;
  }
}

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
  // proxy.ts skips this route so Next does not clone (buffer) the upload body in
  // memory for the proxy. Run the exact same cross-site gate here first.
  if (isCrossSiteCookieRequest(req, req.nextUrl.pathname)) return crossSiteRefusal();

  const access = await requireStationApi(id);
  if (isResponse(access)) return access;
  const st = access.st;

  // Reject an oversized body from its declared length *before* reading it.
  const declared = Number(req.headers.get("content-length") || 0);
  if (Number.isFinite(declared) && declared > MAX_UPLOAD_BYTES + FORM_OVERHEAD_BYTES) {
    return Response.json({ error: `File exceeds the ${formatBytes(MAX_UPLOAD_BYTES)} limit.` }, { status: 413 });
  }

  const dir = mediaDir(st.id);
  // Measure quota and free space before creating the temporary file, so this
  // upload's own bytes are not counted twice and the stream can stop at the
  // room that was actually available.
  const budget = await mediaBudget(dir, st.diskQuotaMb);
  const file = { name: "", size: 0 };
  let tempPath = "";
  let handle: fs.promises.FileHandle | null = null;
  let head: Buffer = Buffer.alloc(0);
  let headChecked = false;

  const cleanup = async () => {
    if (handle) {
      try {
        await handle.close();
      } catch {
        /* already closed */
      }
      handle = null;
    }
    if (tempPath) {
      try {
        await fs.promises.rm(/* turbopackIgnore: true */ tempPath, { force: true });
      } catch {
        /* temporary file may not exist */
      }
      unmarkUploadTempActive(tempPath);
      tempPath = "";
    }
  };

  // An extension is a claim, not a fact: the bytes have to start with the
  // container the name promises. Check the first 64 bytes as they arrive.
  const checkHead = (complete: boolean) => {
    if (headChecked) return;
    if (!complete && head.length < 64) return;
    headChecked = true;
    const verdict = checkAudioContent(file.name, head.subarray(0, 64));
    if (!verdict.ok) throw new UploadError(400, verdict.error);
  };

  const sink: MultipartSink = {
    async write(chunk) {
      if (!handle) throw new Error("Upload file is not open.");
      const nextSize = file.size + chunk.length;
      if (nextSize > MAX_UPLOAD_BYTES) {
        throw new UploadError(413, `File exceeds the ${formatBytes(MAX_UPLOAD_BYTES)} limit.`);
      }
      if (nextSize > budget.maxBytes) {
        const verdict = checkMediaBudget(budget, nextSize, st.diskQuotaMb);
        if (!verdict.ok) throw new UploadError(verdict.status, verdict.error);
      }
      if (head.length < 64) {
        const take = Math.min(64 - head.length, chunk.length);
        if (take > 0) head = Buffer.concat([head, Buffer.from(chunk.subarray(0, take))]);
        checkHead(false);
      }
      await writeAll(handle, chunk);
      file.size = nextSize;
    },
    async end() {
      checkHead(true);
      if (handle) {
        await handle.close();
        handle = null;
      }
    },
  };

  try {
    const parsed = await readMultipartFile(req.body, req.headers.get("content-type"), {
      onFile: async ({ fileName }) => {
        file.name = fileName;
        const ext = extensionOf(file.name);
        if (!AUDIO_EXTENSION_SET.has(ext)) {
          throw new UploadError(
            400,
            `Unsupported file type "${ext || "?"}". Use: ${AUDIO_EXTENSIONS.join(", ")}`
          );
        }
        tempPath = path.join(
          /* turbopackIgnore: true */ dir,
          `${UPLOAD_TEMP_PREFIX}${randomUUID()}${UPLOAD_TEMP_SUFFIX}`
        );
        // Mark the file before opening it, so a cleanup pass in this process
        // cannot delete it while it is being written.
        markUploadTempActive(tempPath);
        handle = await fs.promises.open(/* turbopackIgnore: true */ tempPath, "wx");
        return sink;
      },
    });
    if (!parsed) {
      await cleanup();
      return Response.json({ error: "No file provided." }, { status: 400 });
    }

    // Per-file cap, per-station quota and free space — enforced while each
    // chunk arrives and checked once more against the exact file size.
    const room = checkMediaBudget(budget, file.size, st.diskQuotaMb);
    if (!room.ok) {
      await cleanup();
      return Response.json({ error: room.error }, { status: room.status });
    }

    const ext = extensionOf(file.name);
    const safeBase =
      path
        .basename(file.name, ext)
        .replace(/[^a-zA-Z0-9 _.-]/g, "")
        .slice(0, 80) || "track";
    let dest = path.join(/* turbopackIgnore: true */ dir, `${safeBase}${ext}`);
    let n = 1;
    while (fs.existsSync(/* turbopackIgnore: true */ dest)) {
      dest = path.join(dir, `${safeBase}-${n++}${ext}`);
    }
    await fs.promises.rename(/* turbopackIgnore: true */ tempPath, dest);
    unmarkUploadTempActive(tempPath);
    tempPath = "";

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
    if (st.normalize && file.size <= 80 * 1024 * 1024 && levellingAvailable()) {
      const levelled = await levelTrack(dest, st.bitrate);
      if (levelled.ok && levelled.path) dest = levelled.path;
      else if (levelled.error) console.warn(`[media] loudness levelling skipped for ${safeBase}: ${levelled.error}`);
    }

    // metadata (best effort)
    const parsedMeta = await parseTrackMeta(dest, safeBase);

    const [row] = await db()
      .insert(mediaFiles)
      .values({
        stationId: st.id,
        path: dest,
        title: parsedMeta.title,
        artist: parsedMeta.artist,
        duration: parsedMeta.duration,
        isrc: parsedMeta.isrc,
        bpm: parsedMeta.bpm,
        musicalKey: parsedMeta.musicalKey,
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
    await cleanup();
    if (err instanceof UploadError) {
      return Response.json({ error: err.message }, { status: err.status });
    }
    if (err instanceof MultipartParseError) {
      return Response.json({ error: "Expected multipart form data." }, { status: 400 });
    }
    console.error("[media] upload failed:", err);
    return Response.json({ error: "Upload failed." }, { status: 500 });
  }
}
