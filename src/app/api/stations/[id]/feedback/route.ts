import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { createHash } from "node:crypto";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { getNowPlaying } from "@/lib/nowplaying";
import { clientIp } from "@/lib/turnstile";
import { RateWindow } from "@/lib/rate-window";
import { readJsonBody } from "@/lib/request-body";
import {
  feedbackSummary,
  feedbackTrackKey,
  findFeedbackMedia,
  isFeedbackVote,
  recordFeedback,
} from "@/lib/track-feedback";

export const dynamic = "force-dynamic";

/**
 * Rotation feedback: a listener likes, skips or dislikes the track on air
 * (src/lib/track-feedback.ts). Public, because listeners are not signed in.
 *
 * The vote is always about *the current track*: the client sends only its
 * choice, and the track is read from the station's own now-playing answer. A
 * caller cannot vote on any track it likes, nor on a station that is silent.
 *
 * Two budgets, both generous for a listener and small for a script:
 *
 *   * per caller — the address comes from `clientIp`, the panel's one reader
 *     of proxy headers, never from a header the caller typed;
 *   * per station — so many addresses cannot flood one station's table.
 *
 * The listener is stored only as a salted hash, and only to enforce "one vote
 * per track": voting again updates that vote instead of adding another.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BODY_LIMIT = 4 * 1024;

const perCaller = new RateWindow(10 * 60_000, 30);
const perStation = new RateWindow(60_000, 120);

function voterHash(stationId: string, headers: Headers): string {
  const caller = clientIp(headers) ?? "unknown";
  const agent = (headers.get("user-agent") ?? "").slice(0, 200);
  // A fixed salt keeps the same listener comparable across restarts; deployers
  // who want their own set FEEDBACK_HASH_SALT in the panel's environment.
  const salt = process.env.FEEDBACK_HASH_SALT || "letsstreamit-track-feedback";
  return createHash("sha256").update(`${salt}|${stationId}|${caller}|${agent}`).digest("hex");
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!UUID_RE.test(id)) return Response.json({ error: "Station not found." }, { status: 404 });

  const caller = clientIp(req.headers) ?? "unknown";
  if (!perCaller.hit(caller)) {
    return Response.json({ error: "Too many votes — slow down." }, { status: 429 });
  }
  if (!perStation.hit(id)) {
    return Response.json({ error: "Too many votes for this station — slow down." }, { status: 429 });
  }

  const rows = await db().select().from(stations).where(eq(stations.id, id)).limit(1);
  const st = rows[0];
  if (!st) return Response.json({ error: "Station not found." }, { status: 404 });

  const read = await readJsonBody<unknown>(req, BODY_LIMIT);
  if (!read.ok) return read.response;
  const body = read.body as { vote?: unknown } | null;
  const vote = body && typeof body === "object" ? body.vote : undefined;
  if (!isFeedbackVote(vote)) {
    return Response.json({ error: "Vote must be like, skip or dislike." }, { status: 400 });
  }

  const now = await getNowPlaying(st);
  if (!now.online || !now.title) {
    return Response.json({ error: "Nothing is playing right now." }, { status: 409 });
  }

  const track = feedbackTrackKey(now.title, now.artist);
  if (!track.trackKey || track.trackKey === "|") {
    return Response.json({ error: "The current track has no title to vote on." }, { status: 409 });
  }
  const mediaId = await findFeedbackMedia(st.id, track.title, track.artist);

  await recordFeedback({
    stationId: st.id,
    mediaId,
    trackKey: track.trackKey,
    vote,
    voterHash: voterHash(st.id, req.headers),
  });
  const summary = await feedbackSummary(st.id, track.trackKey);
  return Response.json(
    { ok: true, vote, summary },
    { headers: { "Cache-Control": "no-store" } }
  );
}
