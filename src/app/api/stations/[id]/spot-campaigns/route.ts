import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { isResponse } from "@/lib/auth";
import { requireStationApi } from "@/lib/stations";
import { db } from "@/lib/db";
import { spotCampaigns, spots } from "@/lib/schema";
import { readJsonBody } from "@/lib/request-body";
import { campaignBoard, spotProofOfPlay } from "@/lib/spot-campaigns";

/**
 * Sponsorship campaigns for a station's AutoDJ spots (src/lib/spot-campaigns.ts).
 *
 * GET    → the spots, their play counts (today/week) and every campaign.
 * GET ?proof=<spotId>&days=30 → proof-of-play timestamps for one spot.
 * POST   → create a campaign for one of this station's spots.
 * DELETE ?id=… → remove a campaign (the spot keeps airing on its interval).
 *
 * Crew can manage campaigns: selling a sponsorship is operational work, not an
 * ownership decision, and the same rule governs the rest of the station tabs.
 */
export const dynamic = "force-dynamic";

const MAX_TEXT = 120;

function int(value: unknown, min: number, max: number, fallback = 0): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.round(parsed)));
}

function dateOrNull(value: unknown): Date | null {
  if (typeof value !== "string" || !value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id);
  if (isResponse(access)) return access;

  const proof = new URL(req.url).searchParams.get("proof");
  if (proof) {
    const owned = await db()
      .select({ id: spots.id })
      .from(spots)
      .where(and(eq(spots.stationId, id), eq(spots.id, proof)))
      .limit(1);
    if (!owned[0]) return Response.json({ error: "Spot not found." }, { status: 404 });
    const days = int(new URL(req.url).searchParams.get("days"), 1, 365, 30);
    return Response.json(await spotProofOfPlay(id, proof, days), { headers: { "Cache-Control": "no-store" } });
  }

  return Response.json(await campaignBoard(id), { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id);
  if (isResponse(access)) return access;

  const read = await readJsonBody<Record<string, unknown>>(req);
  if (!read.ok) return read.response;
  const body = read.body;
  const spotId = typeof body.spotId === "string" ? body.spotId : "";
  const name = typeof body.name === "string" ? body.name.trim().slice(0, MAX_TEXT) : "";
  if (!spotId || !name) return Response.json({ error: "A spot and a campaign name are required." }, { status: 400 });

  const owned = await db()
    .select({ id: spots.id })
    .from(spots)
    .where(and(eq(spots.stationId, id), eq(spots.id, spotId)))
    .limit(1);
  if (!owned[0]) return Response.json({ error: "That spot does not belong to this station." }, { status: 404 });

  const startsAt = dateOrNull(body.startsAt);
  const endsAt = dateOrNull(body.endsAt);
  if (startsAt && endsAt && endsAt <= startsAt) {
    return Response.json({ error: "The campaign ends before it starts." }, { status: 400 });
  }

  const [row] = await db()
    .insert(spotCampaigns)
    .values({
      stationId: id,
      spotId,
      name,
      sponsor: typeof body.sponsor === "string" ? body.sponsor.trim().slice(0, MAX_TEXT) : "",
      startsAt,
      endsAt,
      maxPerDay: int(body.maxPerDay, 0, 1000),
      maxPerWeek: int(body.maxPerWeek, 0, 5000),
      startMinute: int(body.startMinute, 0, 1440),
      endMinute: int(body.endMinute, 0, 1440, 1440),
      active: body.active !== false,
    })
    .returning();
  return Response.json({ campaign: row }, { status: 201 });
}

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id);
  if (isResponse(access)) return access;
  const campaignId = new URL(req.url).searchParams.get("id") || "";
  if (!campaignId) return Response.json({ error: "Which campaign?" }, { status: 400 });
  await db()
    .delete(spotCampaigns)
    .where(and(eq(spotCampaigns.stationId, id), eq(spotCampaigns.id, campaignId)));
  return new Response(null, { status: 204 });
}
