import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { isResponse, requireUserApi } from "@/lib/auth";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { generateLiner, listVoices, ttsConfigured } from "@/lib/liners";

/** AI station liners (feature 5) — text in, air-ready voice track out. */
export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  const { id } = await ctx.params;
  const rows = await db().select().from(stations).where(eq(stations.id, id)).limit(1);
  if (!rows[0]) return Response.json({ error: "Station not found." }, { status: 404 });

  return Response.json({
    configured: ttsConfigured(),
    voices: await listVoices(),
    defaultVoiceId: process.env.ELEVENLABS_VOICE_ID || null,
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
    return Response.json({ error: "Only the station owner can generate liners." }, { status: 403 });
  }

  let body: { text?: string; voiceId?: string; label?: string; intervalTracks?: number };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const result = await generateLiner({
    stationId: st.id,
    text: String(body.text || ""),
    voiceId: body.voiceId,
    label: body.label,
    intervalTracks: Number(body.intervalTracks) || 5,
  });
  if (!result.ok) return Response.json({ error: result.error }, { status: 400 });
  return Response.json(result, { status: 201 });
}
