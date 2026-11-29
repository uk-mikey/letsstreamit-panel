import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { errorEvents, stations } from "@/lib/schema";
import { clientIp } from "@/lib/turnstile";

/**
 * Player telemetry (public, unauthenticated) — the listener's side of stream
 * health. A player posts one event when audio starts, when it stalls, when it
 * recovers and when the element errors (src/lib/player-telemetry.ts).
 *
 * The row lands in `error_events` with a `player.` prefix, which is the table the
 * admin error console already reads: this is deliberately an observation feed,
 * not a new alerting path. Nothing identifying is stored — the visitor's IP is
 * used for rate limiting only and never written.
 */
export const dynamic = "force-dynamic";

const EVENTS = new Set(["start", "stall", "rebuffer", "error"]);
/** Per visitor per station, so one broken player cannot fill the table. */
const LIMIT = 20;
const WINDOW_MS = 60_000;

const hits = new Map<string, { count: number; resetAt: number }>();

function allowed(key: string): boolean {
  const now = Date.now();
  const entry = hits.get(key);
  if (!entry || entry.resetAt <= now) {
    hits.set(key, { count: 1, resetAt: now + WINDOW_MS });
    if (hits.size > 2000) {
      for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
    }
    return true;
  }
  entry.count += 1;
  return entry.count <= LIMIT;
}

function num(value: unknown, min: number, max: number): number | null {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return null;
  return Math.max(min, Math.min(max, Math.round(parsed)));
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const rows = await db().select({ id: stations.id }).from(stations).where(eq(stations.id, id)).limit(1);
  if (!rows[0]) return Response.json({ error: "Station not found." }, { status: 404 });

  if (!allowed(`${id}:${clientIp(req.headers)}`)) {
    return Response.json({ error: "Too many reports." }, { status: 429 });
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return Response.json({ error: "Expected JSON." }, { status: 400 });
  }
  const event = typeof body.event === "string" ? body.event : "";
  if (!EVENTS.has(event)) return Response.json({ error: "Unknown event." }, { status: 400 });

  const detail = {
    stationId: id,
    secondsToAudio: num(body.secondsToAudio, 0, 600),
    bitrate: num(body.bitrate, 32, 320),
    mediaError: num(body.mediaError, 0, 999),
  };

  await db()
    .insert(errorEvents)
    .values({
      // `warn`: a stall is worth seeing in the console, not worth the red band
      // the panel reserves for a thrown exception.
      level: "warn",
      message: `player.${event}`,
      context: JSON.stringify(detail).slice(0, 500),
      path: `/s/${id}`,
    })
    .catch(() => {
      /* telemetry is best effort: a full disk must not fail a listener */
    });

  return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
}
