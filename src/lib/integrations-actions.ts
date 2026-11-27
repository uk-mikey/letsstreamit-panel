/**
 * Admin actions shared by the integrations console and the scheduler: they are
 * the write side of features 4 (Mux replays) and 12 (offsite archive).
 */
import { desc, eq } from "drizzle-orm";
import { db } from "./db";
import { recordings } from "./schema";
import { archiveConfigured, archiveRecording, archiveSummary } from "./archive";

/**
 * Archive one recording (by id) or the newest un-archived ones when no id is
 * given. Bounded so the admin request stays responsive.
 */
export async function commitArchive(recordingId?: string): Promise<{
  ok: boolean;
  uploaded: number;
  error?: string;
  summary: { uploaded: number; pending: number; failed: number };
}> {
  if (!archiveConfigured()) {
    return {
      ok: false,
      uploaded: 0,
      error: "Offsite storage is not configured (set S3_ENDPOINT, S3_BUCKET and keys).",
      summary: await archiveSummary(),
    };
  }

  const rows = recordingId
    ? await db().select().from(recordings).where(eq(recordings.id, recordingId))
    : await db().select().from(recordings).orderBy(desc(recordings.createdAt)).limit(10);

  let uploaded = 0;
  let error: string | undefined;
  for (const rec of rows) {
    const result = await archiveRecording({
      id: rec.id,
      stationId: rec.stationId,
      filePath: rec.filePath,
      archiveStatus: rec.archiveStatus,
    });
    if (result.ok) uploaded += 1;
    else error = error ?? result.error;
  }

  return { ok: true, uploaded, error, summary: await archiveSummary() };
}

/** Store the Mux asset/playback ids after a successful publish. */
export async function commitRecordingMux(
  recordingId: string,
  assetId: string,
  playbackId: string
): Promise<void> {
  await db()
    .update(recordings)
    .set({ muxAssetId: assetId, muxPlaybackId: playbackId })
    .where(eq(recordings.id, recordingId));
}
