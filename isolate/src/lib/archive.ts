/**
 * Offsite archive (feature 12) — Backblaze B2, Wasabi, Cloudflare R2 or S3.
 *
 * The panel writes recordings, clips and backups to its own disk, which is one
 * disk failure away from losing a year of shows. This copies finished files to
 * cheap object storage using the S3 helper the app already has (`src/lib/storage.ts`),
 * so switching providers is configuration, not code.
 *
 * Each recording tracks its own `archive_status`, so a failed upload is retried
 * by the scheduler instead of being silently forgotten.
 */
import fs from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { db } from "./db";
import { recordings } from "./schema";
import { remoteConfigured, uploadFile } from "./storage";

export type StoragePreset = {
  id: "r2" | "b2" | "wasabi" | "s3" | "custom";
  label: string;
  /** Endpoint to paste into S3_ENDPOINT. */
  endpoint: string;
  /** S3_REGION value that provider expects. */
  region: string;
  notes: string;
};

/** Endpoint templates for the four S3-compatible providers the panel supports. */
export function storagePresets(): StoragePreset[] {
  return [
    {
      id: "r2",
      label: "Cloudflare R2",
      endpoint: "https://<account-id>.r2.cloudflarestorage.com",
      region: "auto",
      notes: "No egress fees — the cheapest option when listeners stream archives back.",
    },
    {
      id: "b2",
      label: "Backblaze B2",
      endpoint: "https://s3.<region>.backblazeb2.com",
      region: "us-west-004",
      notes: "About a quarter of the price of S3; free egress up to 3× stored bytes.",
    },
    {
      id: "wasabi",
      label: "Wasabi",
      endpoint: "https://s3.<region>.wasabisys.com",
      region: "us-east-1",
      notes: "Flat pricing with no egress or API-request fees.",
    },
    {
      id: "s3",
      label: "AWS S3",
      endpoint: "https://s3.<region>.amazonaws.com",
      region: "us-east-1",
      notes: "Use lifecycle rules to move old shows to Glacier.",
    },
    {
      id: "custom",
      label: "Any S3-compatible endpoint",
      endpoint: "https://…",
      region: "auto",
      notes: "MinIO, Tigris, Storj and friends all speak the same API.",
    },
  ];
}

export function archiveConfigured(): boolean {
  return remoteConfigured();
}

/** Object key for one recording: station-scoped, filename preserved. */
export function archiveKey(stationId: string, filePath: string): string {
  const name = path.basename(filePath).replace(/[^\w.\-]+/g, "_");
  return `archive/recordings/${stationId}/${name}`;
}

/**
 * Upload one recording if it is not archived yet, then record the outcome.
 * Safe to call repeatedly: already-uploaded rows are skipped.
 */
export async function archiveRecording(rec: {
  id: string;
  stationId: string;
  filePath: string;
  archiveStatus?: string;
}): Promise<{ ok: boolean; key?: string; error?: string }> {
  if (!archiveConfigured()) {
    return {
      ok: false,
      error: "Offsite storage is not configured — add its S3 endpoint, bucket and keys in Admin → Integrations.",
    };
  }
  if (rec.archiveStatus === "uploaded") return { ok: true };
  if (!fs.existsSync(rec.filePath)) {
    await db().update(recordings).set({ archiveStatus: "failed" }).where(eq(recordings.id, rec.id));
    return { ok: false, error: "The recording file is missing." };
  }

  const key = archiveKey(rec.stationId, rec.filePath);
  try {
    const body = fs.readFileSync(rec.filePath);
    const result = await uploadFile(key, body, "audio/mpeg");
    if (!result.ok) {
      await db().update(recordings).set({ archiveStatus: "failed" }).where(eq(recordings.id, rec.id));
      return { ok: false, error: result.error };
    }
    await db()
      .update(recordings)
      .set({ archiveStatus: "uploaded", remoteKey: key })
      .where(eq(recordings.id, rec.id));
    return { ok: true, key };
  } catch (err) {
    await db().update(recordings).set({ archiveStatus: "failed" }).where(eq(recordings.id, rec.id));
    return { ok: false, error: (err as Error).message.slice(0, 200) };
  }
}

/** Counts for the admin card: how much of the archive is safely off the box. */
export async function archiveSummary(): Promise<{ uploaded: number; pending: number; failed: number }> {
  const rows = await db()
    .select({ status: recordings.archiveStatus })
    .from(recordings);
  return {
    uploaded: rows.filter((r) => r.status === "uploaded").length,
    pending: rows.filter((r) => r.status === "" || r.status === "pending").length,
    failed: rows.filter((r) => r.status === "failed").length,
  };
}
