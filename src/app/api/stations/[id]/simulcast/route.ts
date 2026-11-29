import { NextRequest } from "next/server";
import { and, eq, ne } from "drizzle-orm";
import { isResponse } from "@/lib/auth";
import { requireStationApi } from "@/lib/stations";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { simulcastStatus, startSimulcast, stopSimulcast } from "@/lib/simulcast";

/**
 * Simulcast control (src/lib/simulcast.ts).
 *
 * GET    → the relay's state plus the stations this account could carry. Only
 *          stations owned by the same account are offered: carrying someone
 *          else's stream is their decision, not a setting on your page.
 * POST   → `{ sourceId }`, start carrying that station on this one.
 * DELETE → stop carrying; this station falls back to whatever it was doing.
 */
export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id);
  if (isResponse(access)) return access;
  const target = access.st;

  const sources = await db()
    .select({
      id: stations.id,
      name: stations.name,
      slug: stations.slug,
      status: stations.status,
      kind: stations.kind,
    })
    .from(stations)
    .where(and(eq(stations.userId, target.userId), ne(stations.id, target.id)))
    .orderBy(stations.name);

  return Response.json(
    { status: simulcastStatus(target.id), sources, targetAutodj: target.autodjEnabled },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id);
  if (isResponse(access)) return access;
  const target = access.st;

  let body: { sourceId?: string };
  try {
    body = (await req.json()) as { sourceId?: string };
  } catch {
    return Response.json({ error: "Expected JSON." }, { status: 400 });
  }
  const sourceId = typeof body.sourceId === "string" ? body.sourceId : "";
  if (!sourceId) return Response.json({ error: "Choose a source station." }, { status: 400 });

  const rows = await db()
    .select()
    .from(stations)
    .where(and(eq(stations.id, sourceId), eq(stations.userId, target.userId)))
    .limit(1);
  if (!rows[0]) return Response.json({ error: "That station is not on this account." }, { status: 404 });

  const started = startSimulcast(target, rows[0]);
  if (!started.ok) return Response.json({ error: started.error }, { status: 409 });
  return Response.json({ status: simulcastStatus(target.id) }, { status: 201 });
}

export async function DELETE(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id);
  if (isResponse(access)) return access;
  stopSimulcast(id);
  return new Response(null, { status: 204 });
}
