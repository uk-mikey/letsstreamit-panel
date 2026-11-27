import fs from "node:fs";
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { isResponse, requireUserApi } from "@/lib/auth";
import { db } from "@/lib/db";
import { recordings, stations } from "@/lib/schema";
import {
  getRecording,
  listRecordings,
  recordingChapters,
  registerRecordings,
  startTranscription,
  transcriptionConfigured,
  uploadRecording,
} from "@/lib/recordings";
import { remoteConfigured } from "@/lib/storage";
import { sql } from "drizzle-orm";
import { validateChapters } from "@/lib/programming-shared";
import { isUuid } from "@/lib/studio-shared";
import { writeShowNotes } from "@/lib/shownotes";
import { recordAudit } from "@/lib/audit";

/**
 * Episode archive (features 3 & 4). GET is public (the station's episode list
 * for its page and podcast feed); POST/PATCH/DELETE are owner actions.
 */
export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const rows = await db().select().from(stations).where(eq(stations.id, id)).limit(1);
  const st = rows[0];
  if (!st) return Response.json({ error: "Station not found." }, { status: 404 });

  const list = await listRecordings(st.id, 200);
  return Response.json({
    recordingEnabled: st.recordShows,
    storageConfigured: remoteConfigured(),
    transcriptionConfigured: transcriptionConfigured(),
    episodes: list.map((r) => ({
      id: r.id,
      title: r.title,
      createdAt: r.createdAt,
      sizeBytes: r.sizeBytes,
      durationSecs: r.durationSecs,
      status: r.status,
      summary: r.summary,
      transcriptStatus: r.transcriptStatus,
      chapters: recordingChapters(r),
      audioUrl: `/api/stations/${st.id}/audio/recording/${r.id}`,
    })),
  });
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  const { id } = await ctx.params;
  const rows = await db().select().from(stations).where(eq(stations.id, id)).limit(1);
  const st = rows[0];
  if (!st) return Response.json({ error: "Station not found." }, { status: 404 });
  if (user.role !== "admin" && user.id !== st.userId) {
    return Response.json({ error: "Only the station owner can manage episodes." }, { status: 403 });
  }

  let body: { action?: string; recordingId?: string; chapters?: unknown };
  try {
    const input: unknown = await req.json();
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid body");
    body = input as typeof body;
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  if (body.action === "register") {
    const added = await registerRecordings(st.id);
    return Response.json({ added });
  }

  const recordingId = String(body.recordingId || "");
  if (!isUuid(recordingId)) return Response.json({ error: "A valid recordingId is required." }, { status: 400 });
  const rec = await getRecording(recordingId);
  if (!rec || rec.stationId !== st.id) {
    return Response.json({ error: "Episode not found." }, { status: 404 });
  }

  if (body.action === "chapters") {
    const chapters = validateChapters(body.chapters, rec.durationSecs);
    if (!chapters) return Response.json({ error: "Use up to 100 unique chapter times in whole seconds within the recording, with titles of 1–120 characters." }, { status: 400 });
    await db().transaction(async (tx) => {
      await tx.update(recordings).set({ manualChapters: JSON.stringify(chapters) }).where(eq(recordings.id, rec.id));
      await tx.execute(sql`INSERT INTO station_audit (station_id, actor_id, actor_name, action, detail) VALUES (${st.id}, ${user.id}, ${user.name || "Owner"}, 'recording.chapters', ${`${rec.title}: saved ${chapters.length} manual chapters.`})`);
    });
    return Response.json({ ok: true, chapters });
  }

  if (body.action === "notes") {
    // Show notes written from the tracklist (src/lib/shownotes.ts): deterministic,
    // no model and no key, using the history the panel already recorded for the
    // episode's own window.
    const result = await writeShowNotes(rec);
    if (!result.ok) return Response.json({ error: result.error }, { status: 400 });
    await recordAudit({
      stationId: st.id,
      actorId: user.id,
      actorName: user.name || "Owner",
      action: "recording.notes",
      detail: `${rec.title}: wrote show notes from ${result.tracks} logged tracks.`,
    });
    return Response.json({ ok: true, summary: result.summary });
  }

  if (body.action === "upload") {
    const result = await uploadRecording(rec);
    if (!result.ok) return Response.json({ error: result.error }, { status: 400 });
    // Archiving an episode is the natural moment to transcribe it too.
    void startTranscription({ ...rec, status: "uploaded" });
    return Response.json({ ok: true, location: result.location });
  }

  if (body.action === "transcribe") {
    const result = await startTranscription(rec);
    if (!result.ok) return Response.json({ error: result.error }, { status: 400 });
    return Response.json({ ok: true });
  }

  if (body.action === "delete") {
    try {
      fs.unlinkSync(rec.filePath);
    } catch {
      /* file already gone */
    }
    await db().delete(recordings).where(eq(recordings.id, rec.id));
    return Response.json({ ok: true });
  }

  return Response.json({ error: "Unknown action." }, { status: 400 });
}
