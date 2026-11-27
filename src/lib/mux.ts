/**
 * Video VOD delivery (feature 4) — Mux.
 *
 * A finished show is an MP3 on the station's disk. Publishing it to Mux turns it
 * into an HLS asset served from a CDN, so the episode page keeps working while
 * the box is busy (or the recording is archived and deleted), and listeners get
 * adaptive playback instead of a single 128 kbps download.
 *
 * Uploads go through Mux's direct-upload flow: create an upload → PUT the file →
 * poll for the asset → poll until the asset is playable.
 */
import fs from "node:fs";
import path from "node:path";
import { integrationValue } from "./integration-env";

const API = "https://api.mux.com/video/v1";

function tokenId(): string {
  return integrationValue("MUX_TOKEN_ID");
}

function tokenSecret(): string {
  return integrationValue("MUX_TOKEN_SECRET");
}

export function muxConfigured(): boolean {
  return tokenId() !== "" && tokenSecret() !== "";
}

function authHeader(): string {
  return `Basic ${Buffer.from(`${tokenId()}:${tokenSecret()}`).toString("base64")}`;
}

async function api<T>(
  apiPath: string,
  init: { method?: string; body?: unknown } = {}
): Promise<{ ok: boolean; data?: T; error?: string }> {
  if (!muxConfigured()) {
    return { ok: false, error: "Mux is not configured — add its credentials in Admin → Integrations." };
  }
  try {
    const res = await fetch(`${API}${apiPath}`, {
      method: init.method ?? "GET",
      headers: {
        Authorization: authHeader(),
        ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(20_000),
      cache: "no-store",
    });
    const body = (await res.json().catch(() => ({}))) as { data?: T; error?: { messages?: string[]; message?: string } };
    if (!res.ok) {
      return {
        ok: false,
        error: body.error?.messages?.[0] || body.error?.message || `Mux error (HTTP ${res.status})`,
      };
    }
    return { ok: true, data: body.data };
  } catch (err) {
    return { ok: false, error: `Mux request failed: ${(err as Error).message}` };
  }
}

/** Create a direct upload; the returned URL accepts one PUT of the media file. */
export async function createDirectUpload(passthrough?: string): Promise<{
  ok: boolean;
  uploadId?: string;
  uploadUrl?: string;
  error?: string;
}> {
  const res = await api<{ id: string; url: string }>("/uploads", {
    method: "POST",
    body: {
      cors_origin: "*",
      new_asset_settings: {
        playback_policy: ["public"],
        ...(passthrough ? { passthrough } : {}),
      },
    },
  });
  if (!res.ok || !res.data) return { ok: false, error: res.error };
  return { ok: true, uploadId: res.data.id, uploadUrl: res.data.url };
}

/**
 * PUT a local file to a direct-upload URL. Streams through `fs.openAsBlob` when
 * available so a long show does not have to fit in memory.
 */
export async function uploadFileToMux(
  uploadUrl: string,
  filePath: string,
  contentType = "audio/mpeg"
): Promise<{ ok: boolean; bytes: number; error?: string }> {
  try {
    const size = fs.statSync(filePath).size;
    const openAsBlob = (fs as unknown as { openAsBlob?: (p: string) => Promise<Blob> }).openAsBlob;
    const body: Blob = openAsBlob
      ? await openAsBlob(filePath)
      : new Blob([new Uint8Array(fs.readFileSync(filePath))], { type: contentType });
    const res = await fetch(uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": contentType },
      body,
      signal: AbortSignal.timeout(600_000),
      // @ts-expect-error Node's fetch needs duplex for streamed bodies.
      duplex: "half",
    });
    if (!res.ok) return { ok: false, bytes: 0, error: `Mux upload responded ${res.status}` };
    return { ok: true, bytes: size };
  } catch (err) {
    return { ok: false, bytes: 0, error: (err as Error).message.slice(0, 200) };
  }
}

export async function getUpload(uploadId: string): Promise<{
  ok: boolean;
  assetId?: string | null;
  status?: string;
  error?: string;
}> {
  const res = await api<{ asset_id: string | null; status: string }>(`/uploads/${uploadId}`);
  if (!res.ok || !res.data) return { ok: false, error: res.error };
  return { ok: true, assetId: res.data.asset_id, status: res.data.status };
}

export type MuxAsset = {
  id: string;
  status: string;
  duration?: number;
  playbackId?: string | null;
};

export async function getAsset(assetId: string): Promise<{ ok: boolean; asset?: MuxAsset; error?: string }> {
  const res = await api<{
    id: string;
    status: string;
    duration?: number;
    playback_ids?: { id: string; policy: string }[];
  }>(`/assets/${assetId}`);
  if (!res.ok || !res.data) return { ok: false, error: res.error };
  const playback = res.data.playback_ids?.find((p) => p.policy === "public") ?? res.data.playback_ids?.[0];
  return {
    ok: true,
    asset: {
      id: res.data.id,
      status: res.data.status,
      duration: res.data.duration,
      playbackId: playback?.id ?? null,
    },
  };
}

export async function deleteAsset(assetId: string): Promise<{ ok: boolean; error?: string }> {
  const res = await api(`/assets/${assetId}`, { method: "DELETE" });
  return { ok: res.ok, error: res.error };
}

/** HLS playback URL for a public playback id. */
export function playbackUrl(playbackId: string): string {
  return `https://stream.mux.com/${playbackId}.m3u8`;
}

/** Poster frame, for the episode card. */
export function thumbnailUrl(playbackId: string, width = 640): string {
  return `https://image.mux.com/${playbackId}/thumbnail.jpg?width=${width}`;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Publish one finished recording and wait until it is playable.
 * Returns the asset + playback id the recordings row should store.
 */
export async function publishRecordingFile(
  filePath: string,
  opts: { passthrough?: string; attempts?: number; delayMs?: number; contentType?: string } = {}
): Promise<{ ok: boolean; assetId?: string; playbackId?: string; error?: string }> {
  if (!muxConfigured()) {
    return { ok: false, error: "Mux is not configured — add its credentials in Admin → Integrations." };
  }
  if (!fs.existsSync(filePath)) return { ok: false, error: "The recording file is missing." };

  const upload = await createDirectUpload(opts.passthrough);
  if (!upload.ok || !upload.uploadUrl || !upload.uploadId) return { ok: false, error: upload.error };
  const put = await uploadFileToMux(
    upload.uploadUrl,
    filePath,
    opts.contentType ?? (path.extname(filePath) === ".mp4" ? "video/mp4" : "audio/mpeg")
  );
  if (!put.ok) return { ok: false, error: put.error };

  const attempts = opts.attempts ?? 30;
  const delayMs = opts.delayMs ?? 4000;
  let assetId: string | null = null;
  for (let i = 0; i < attempts && !assetId; i++) {
    await sleep(delayMs);
    const status = await getUpload(upload.uploadId);
    if (!status.ok) return { ok: false, error: status.error };
    assetId = status.assetId ?? null;
  }
  if (!assetId) return { ok: false, error: "Mux did not create an asset for this upload in time." };

  for (let i = 0; i < attempts; i++) {
    const asset = await getAsset(assetId);
    if (!asset.ok || !asset.asset) return { ok: false, error: asset.error };
    if (asset.asset.status === "ready" && asset.asset.playbackId) {
      return { ok: true, assetId: asset.asset.id, playbackId: asset.asset.playbackId };
    }
    if (asset.asset.status === "errored") return { ok: false, error: "Mux failed to process the recording." };
    await sleep(delayMs);
  }
  return { ok: false, error: "The Mux asset is still processing — try again shortly." };
}
