import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { createTipCheckout, stationTips, stripeConfigured } from "@/lib/tips";
import { readJsonBody } from "@/lib/request-body";
import { RateWindow } from "@/lib/rate-window";
import { clientIp } from "@/lib/turnstile";

/**
 * Tips (F14). POST starts a Stripe Checkout session for a tip; GET returns
 * the public supporters leaderboard.
 *
 * Opening a checkout calls Stripe, so the public POST carries both a body cap
 * and a write budget: without one, a script can mint sessions indefinitely at
 * the station owner's API quota.
 */
const perCaller = new RateWindow(60_000, 10);
const perStation = new RateWindow(60_000, 30);

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  // Caller budget first: a loop that is already over its quota costs no query.
  const caller = clientIp(req.headers) || "0.0.0.0";
  if (!perCaller.hit(caller)) {
    return Response.json({ error: "Too many tip attempts — try again in a minute." }, { status: 429 });
  }

  const rows = await db().select().from(stations).where(eq(stations.id, id)).limit(1);
  const st = rows[0];
  if (!st) return Response.json({ error: "Station not found." }, { status: 404 });
  if (!perStation.hit(st.id)) {
    return Response.json({ error: "Too many tips for this station — try again in a minute." }, { status: 429 });
  }

  const read = await readJsonBody<{
    amountCents?: number;
    supporterName?: string;
    message?: string;
    showId?: string;
  }>(req);
  if (!read.ok) return read.response;
  const body = read.body;

  const result = await createTipCheckout({
    stationId: st.id,
    showId: body.showId || null,
    amountCents: Math.floor(Number(body.amountCents) || 0),
    supporterName: body.supporterName,
    message: body.message,
  });
  if ("error" in result) return Response.json({ error: result.error }, { status: 400 });
  // Plugin contact event — after checkout creation succeeded.
  try {
    const { contactEvent } = await import("@/lib/plugins/registry");
    void contactEvent("tip", st.id, `tip $${(Math.floor(Number(body.amountCents) || 0) / 100).toFixed(2)}`);
  } catch {
    /* plugins are optional */
  }
  return Response.json({ url: result.url });
}

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const rows = await db().select().from(stations).where(eq(stations.id, id)).limit(1);
  const st = rows[0];
  if (!st) return Response.json({ error: "Station not found." }, { status: 404 });
  const tips = await stationTips(st.id, 25);
  return Response.json({
    configured: stripeConfigured(),
    tips: tips
      .filter((t) => t.status === "paid")
      .map((t) => ({
        supporterName: t.supporterName,
        amountCents: t.amountCents,
        message: t.message,
        showTitle: t.showTitle,
      })),
  });
}
