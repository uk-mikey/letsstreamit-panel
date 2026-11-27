import { NextRequest } from "next/server";
import { and, eq, sql } from "drizzle-orm";
import { sha256 } from "@/lib/auth";
import { db } from "@/lib/db";
import { requestVotes, songRequests, stations } from "@/lib/schema";
import { clientIp } from "@/lib/turnstile";
import { RateWindow } from "@/lib/rate-window";

/**
 * Request voting (feature 8) — listeners upvote a pending request; the AutoDJ
 * plays the most-voted approved request first. One vote per visitor, keyed by a
 * hash of IP + user-agent (no cookie, no PII stored).
 *
 * The unique index makes a repeat vote a 409, but it does not stop a caller from
 * walking every request id on a station (three queries each), so attempts have a
 * write budget of their own.
 */

const perVoter = new RateWindow(60_000, 30);
const perStation = new RateWindow(60_000, 300);

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string; reqId: string }> }) {
  const { id, reqId } = await ctx.params;

  // One vote per visitor, keyed the same way every other limit in the panel is
  // (see clientIp — the header is read from the proxy this install sits behind,
  // never from whatever the caller typed). The per-visitor budget is spent
  // before any lookup, so a loop costs no queries once it is over.
  const ip = clientIp(req.headers) || "0.0.0.0";
  const voterKey = sha256(`${ip}:${req.headers.get("user-agent") || "ua"}`).slice(0, 40);
  if (!perVoter.hit(voterKey)) {
    return Response.json({ error: "Too many votes — slow down and try again in a minute." }, { status: 429 });
  }

  const rows = await db().select().from(stations).where(eq(stations.id, id)).limit(1);
  const st = rows[0];
  if (!st) return Response.json({ error: "Station not found." }, { status: 404 });

  const request = await db()
    .select()
    .from(songRequests)
    .where(and(eq(songRequests.id, reqId), eq(songRequests.stationId, st.id)))
    .limit(1);
  if (!request[0]) return Response.json({ error: "Request not found." }, { status: 404 });

  if (!perStation.hit(st.id)) {
    return Response.json({ error: "Too many votes for this station — slow down." }, { status: 429 });
  }

  try {
    await db().insert(requestVotes).values({ requestId: reqId, voterKey });
  } catch {
    return Response.json({ error: "You already voted for this one." }, { status: 409 });
  }

  const votes = await db()
    .select({ count: sql<number>`count(*)::int` })
    .from(requestVotes)
    .where(eq(requestVotes.requestId, reqId));
  return Response.json({ ok: true, votes: votes[0]?.count ?? 1 });
}
