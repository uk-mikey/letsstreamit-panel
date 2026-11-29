import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { isResponse } from "@/lib/auth";
import { requireStationApi } from "@/lib/stations";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { getCurrentUser } from "@/lib/auth";
import {
  MAX_SOURCE_CHUNK,
  browserSourceStatus,
  pushSourceChunk,
  startBrowserSource,
  stopBrowserSource,
} from "@/lib/browser-source";

/**
 * Browser go-live (src/lib/browser-source.ts).
 *
 * POST   → begin a session; returns the opaque id the browser puts on every chunk.
 * PATCH  → one recorded chunk (`{ sessionId, audio }`, base64).
 * DELETE → end the session.
 * GET    → whether this station is being fed from a browser right now.
 *
 * The station's source password stays on the server: the browser never receives
 * it, and a session id is only accepted from the account that minted it.
 */
export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id);
  if (isResponse(access)) return access;
  return Response.json(browserSourceStatus(id), { headers: { "Cache-Control": "no-store" } });
}

export async function POST(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id);
  if (isResponse(access)) return access;
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Sign in first." }, { status: 401 });

  // Re-read the station so the source gets the current password and port, not
  // whatever the access check cached.
  const rows = await db().select().from(stations).where(eq(stations.id, id)).limit(1);
  if (!rows[0]) return Response.json({ error: "Station not found." }, { status: 404 });

  const started = startBrowserSource(rows[0], user.id);
  if (!started.ok) return Response.json({ error: started.error }, { status: 409 });
  return Response.json({ sessionId: started.sessionId }, { status: 201 });
}

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id);
  if (isResponse(access)) return access;
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Sign in first." }, { status: 401 });

  // Declared length first: base64 of a chunk is ~4/3 of its bytes, and the body
  // must not be buffered before it is known to be in range.
  const declared = Number(req.headers.get("content-length") || 0);
  if (Number.isFinite(declared) && declared > MAX_SOURCE_CHUNK * 2) {
    return Response.json({ error: "Chunk too large." }, { status: 413 });
  }
  let body: { sessionId?: string; audio?: string };
  try {
    body = (await req.json()) as { sessionId?: string; audio?: string };
  } catch {
    return Response.json({ error: "Expected JSON." }, { status: 400 });
  }
  const sessionId = typeof body.sessionId === "string" ? body.sessionId : "";
  const audio = typeof body.audio === "string" ? body.audio : "";
  if (!sessionId || !audio) return Response.json({ error: "sessionId and audio are required." }, { status: 400 });
  const chunk = Buffer.from(audio, "base64");
  if (chunk.length === 0 || chunk.length > MAX_SOURCE_CHUNK) {
    return Response.json({ error: "Chunk size out of range." }, { status: 413 });
  }
  const pushed = pushSourceChunk(sessionId, user.id, chunk);
  if (!pushed.ok) return Response.json({ error: pushed.error }, { status: 409 });
  return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
}

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id);
  if (isResponse(access)) return access;
  const sessionId = new URL(req.url).searchParams.get("sessionId") || "";
  if (sessionId) stopBrowserSource(sessionId);
  return new Response(null, { status: 204 });
}
