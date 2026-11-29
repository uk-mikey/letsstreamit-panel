import { NextRequest } from "next/server";
import { desc, eq } from "drizzle-orm";
import { isResponse, requireUserApi } from "@/lib/auth";
import { db } from "@/lib/db";
import { songRequests, stations } from "@/lib/schema";
import { flag, guardAbuse } from "@/lib/fingerprint";
import { clientIp } from "@/lib/turnstile";
import { capture } from "@/lib/analytics";
import { readJsonBody } from "@/lib/request-body";
import { requestQueue } from "@/lib/request-eta";

/**
 * Song requests (F11). POST is public — listeners request from the station
 * page; GET lists a station's requests for its owner (moderation lives in the
 * dashboard Fans tab).
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const rows = await db().select().from(stations).where(eq(stations.id, id)).limit(1);
  const st = rows[0];
  if (!st) return Response.json({ error: "Station not found." }, { status: 404 });

  // Public form: bounded before parsing (src/lib/request-body.ts).
  const read = await readJsonBody<{
    track?: string;
    requestedBy?: string;
    note?: string;
    fingerprintRequestId?: string;
  }>(req);
  if (!read.ok) return read.response;
  const body = read.body;
  const track = (body.track || "").trim().slice(0, 120);
  if (!track) return Response.json({ error: "Track is required." }, { status: 400 });

  // Abuse protection (feature 13): rate-limit per visitor, not per IP, so one
  // person behind a shared connection cannot flood the queue.
  const guard = await guardAbuse({
    kind: "request",
    stationId: st.id,
    // The one implementation of "whose request is this" — see clientIp.
    ip: clientIp(req.headers),
    userAgent: req.headers.get("user-agent"),
    requestId: body.fingerprintRequestId ?? null,
    limit: 15,
  });
  if (!guard.allowed) return Response.json({ error: guard.reason }, { status: 429 });

  const [row] = await db()
    .insert(songRequests)
    .values({
      stationId: st.id,
      track,
      requestedBy: (body.requestedBy || "").trim().slice(0, 60),
      note: (body.note || "").trim().slice(0, 200),
    })
    .onConflictDoNothing()
    .returning();
  if (!row) return Response.json({ error: "This song is already awaiting review or queued. Vote for the existing request instead." }, { status: 409 });

  await flag({ kind: "request", stationId: st.id, hash: guard.visitorHash });
  void capture("song_requested", (body.requestedBy || "").trim() || "listener", {
    stationId: st.id,
    stationName: st.name,
    track,
  });
  // Plugin contact event — after the request row is saved.
  try {
    const { contactEvent } = await import("@/lib/plugins/registry");
    void contactEvent("request", st.id, `song request: ${track.slice(0, 80)}`);
  } catch {
    /* plugins are optional */
  }
  // Tell the listener where their request lands: an approved-request queue with
  // an estimate, not a promise. `pending` requests are not in it — approval is
  // the owner's decision (Fans → requests).
  const queue = await requestQueue(st.id);
  return Response.json(
    { request: row, queue: { waiting: queue.waiting, etaMinutes: queue.etaMinutes } },
    { status: 201 }
  );
}

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  const { id } = await ctx.params;
  const rows = await db().select().from(stations).where(eq(stations.id, id)).limit(1);
  const st = rows[0];
  if (!st || (user.role !== "admin" && st.userId !== user.id))
    return Response.json({ error: "Station not found." }, { status: 404 });

  const requests = await db()
    .select()
    .from(songRequests)
    .where(eq(songRequests.stationId, st.id))
    .orderBy(desc(songRequests.createdAt))
    .limit(100);
  // The same estimate the listener sees, per row, so the owner's list answers
  // "how long has this been waiting" as well as "what is waiting".
  const eta = new Map((await requestQueue(st.id)).entries.map((entry) => [entry.id, entry.etaMinutes]));
  return Response.json({ requests: requests.map((row) => ({ ...row, etaMinutes: eta.get(row.id) ?? null })) });
}
