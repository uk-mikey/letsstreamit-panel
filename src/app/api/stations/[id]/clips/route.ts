import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { isResponse, requireUserApi } from "@/lib/auth";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { cutClip, deleteClip, listClips } from "@/lib/clips";
import { getRecording } from "@/lib/recordings";

/** Clips (feature 9) — cut shareable moments out of an episode. */
export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const rows = await db().select().from(stations).where(eq(stations.id, id)).limit(1);
  const st = rows[0];
  if (!st) return Response.json({ error: "Station not found." }, { status: 404 });

  const clips = await listClips(st.id, 100);
  return Response.json({
    clips: clips.map((c) => ({
      id: c.id,
      title: c.title,
      createdAt: c.createdAt,
      seconds: Math.max(0, c.endSecs - c.startSecs),
      audioUrl: `/api/stations/${st.id}/audio/clip/${c.id}`,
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
    return Response.json({ error: "Only the station owner can cut clips." }, { status: 403 });
  }

  let body: { recordingId?: string; title?: string; startSecs?: number; endSecs?: number };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  const rec = await getRecording(String(body.recordingId || ""));
  if (!rec || rec.stationId !== st.id) {
    return Response.json({ error: "Episode not found." }, { status: 404 });
  }

  const result = await cutClip({
    recording: rec,
    title: String(body.title || "Clip"),
    startSecs: Number(body.startSecs) || 0,
    endSecs: Number(body.endSecs) || 0,
  });
  if (!result.ok) return Response.json({ error: result.error }, { status: 400 });
  return Response.json({ clip: result.clip }, { status: 201 });
}

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  const { id } = await ctx.params;
  const rows = await db().select().from(stations).where(eq(stations.id, id)).limit(1);
  const st = rows[0];
  if (!st) return Response.json({ error: "Station not found." }, { status: 404 });
  if (user.role !== "admin" && user.id !== st.userId) {
    return Response.json({ error: "Only the station owner can delete clips." }, { status: 403 });
  }
  const clipId = new URL(req.url).searchParams.get("clipId");
  if (!clipId) return Response.json({ error: "Missing clipId." }, { status: 400 });
  await deleteClip(clipId);
  return Response.json({ ok: true });
}
