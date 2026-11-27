import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { getCurrentUser, isResponse, requireUserApi } from "@/lib/auth";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { getNowPlaying } from "@/lib/nowplaying";
import {
  hasHype,
  hypeCount,
  hypeTotals,
  hypedBoard,
  recentTrackKeys,
  toggleHype,
  trackRef,
  trackRefFromRaw,
} from "@/lib/reactions";
import { DEFAULT_BOARD_LIMIT, clampDays, clampLimit } from "@/lib/hype";
import {
  HYPE_ACTION,
  UNHYPE_ACTION,
  checkHypeLimit,
  noteHypeBlock,
  noteHypeChange,
} from "@/lib/hype-limit";

/**
 * Listener hype (station charts).
 *
 *   GET  — the public board: what is on air, its hype count, whether *you*
 *          hyped it, and the station's most-hyped tracks. No account needed, so
 *          the public charts page can render it; "have I hyped this" is simply
 *          false for a signed-out visitor.
 *   POST — add or remove one hype. Signed in only, and the track has to be one
 *          the station actually put on air (see below), so the chart cannot be
 *          stuffed with songs nobody played. Adding is also rate limited per
 *          listener (src/lib/hype-limit.ts) so one account cannot sweep a
 *          library or drive a toggle loop; un-hyping is never refused, because
 *          a stale hype must always be removable.
 */

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const rows = await db().select().from(stations).where(eq(stations.id, id)).limit(1);
  const st = rows[0];
  if (!st) return Response.json({ error: "Station not found." }, { status: 404 });

  const params = new URL(req.url).searchParams;
  const days = clampDays(Number(params.get("days") ?? 7));
  const limit = clampLimit(Number(params.get("limit") ?? DEFAULT_BOARD_LIMIT));

  // The engine probe and the board are independent — run them together.
  const [user, now, top, totals] = await Promise.all([
    getCurrentUser(),
    getNowPlaying(st),
    hypedBoard(st.id, days, limit),
    hypeTotals(st.id, days),
  ]);

  const track = now.title ? trackRefFromRaw(now.title) : null;
  const [count, hyped] = track
    ? await Promise.all([
        hypeCount(st.id, track.trackKey),
        user ? hasHype(st.id, user.id, track.trackKey) : Promise.resolve(false),
      ])
    : [0, false];

  return Response.json({
    station: { id: st.id, name: st.name, slug: st.slug },
    online: now.online,
    track,
    count,
    hyped,
    signedIn: Boolean(user),
    windowDays: days,
    total: totals.hypes,
    listeners: totals.listeners,
    top,
  });
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const user = await requireUserApi();
  if (isResponse(user)) return user;

  const rows = await db().select().from(stations).where(eq(stations.id, id)).limit(1);
  const st = rows[0];
  if (!st) return Response.json({ error: "Station not found." }, { status: 404 });

  let body: { title?: string; artist?: string; on?: boolean };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  // The public page sends the raw now-playing string; a caller that already
  // split it sends artist + title. Both end up as the same chart key.
  const raw = typeof body.title === "string" ? body.title : "";
  const artist = typeof body.artist === "string" ? body.artist : "";
  const track = artist.trim() ? trackRef(raw, artist) : trackRefFromRaw(raw);
  if (!track) return Response.json({ error: "A track title is required." }, { status: 400 });

  // Which way is this write going? The UI always says, but the API also accepts
  // a bare toggle — resolve it here so neither check below can be applied to a
  // listener who is only *removing* a hype.
  const adding =
    typeof body.on === "boolean" ? body.on : !(await hasHype(st.id, user.id, track.trackKey));

  if (adding) {
    // The rate limit comes first, and deliberately so: the on-air guard below
    // probes the station's streaming server, and a flood must not be able to
    // make the panel hammer Icecast once per request.
    const limited = await checkHypeLimit(user.id);
    if (limited) {
      await noteHypeBlock({ userId: user.id, stationId: st.id, trackKey: track.trackKey });
      return Response.json(
        {
          error: `You're hyping faster than we can keep up — try again in ${limited.retryAfterSeconds}s.`,
          retryAfterSeconds: limited.retryAfterSeconds,
          limit: { window: limited.key, label: limited.label, used: limited.used },
        },
        { status: 429, headers: { "Retry-After": String(limited.retryAfterSeconds) } }
      );
    }

    // …and a hype has to name something this station actually played: the track
    // on air right now, or one of its last few airplays (a listener who taps a
    // beat late must not be refused).
    const [live, recent] = await Promise.all([
      getNowPlaying(st),
      recentTrackKeys(st.id, 10),
    ]);
    const onAir = live.title ? trackRefFromRaw(live.title) : null;
    if (onAir) recent.add(onAir.trackKey);
    if (!recent.has(track.trackKey)) {
      return Response.json(
        { error: "That track isn't on this station — hype the song playing right now." },
        { status: 409 }
      );
    }
  }

  const { liked, count, changed } = await toggleHype({
    stationId: st.id,
    userId: user.id,
    track,
    on: adding,
  });

  // Only a write that actually moved the chart is recorded, so the limit counts
  // real hypes and a no-op request (a retry, a double tap) grows nothing.
  if (changed) {
    await noteHypeChange({
      userId: user.id,
      stationId: st.id,
      trackKey: track.trackKey,
      action: liked ? HYPE_ACTION : UNHYPE_ACTION,
    });
  }

  return Response.json({ ok: true, trackKey: track.trackKey, hyped: liked, count, changed });
}
