import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { getNowPlaying } from "@/lib/nowplaying";
import {
  SAMPLE_SECONDS,
  cachedRecognition,
  recognizeStation,
  recognitionProvider,
} from "@/lib/shazam";

/**
 * Public, per-station song recognition ("what is playing right now?").
 *
 * `GET` is free and does no work: it reports whether recognition is configured
 * and returns the last cached answer, so a station page can paint the card
 * without spending a provider call. `POST` samples the station's own stream and
 * asks Shazam (or AudD) — see src/lib/shazam.ts for the cache and cooldown that
 * bound how often that can happen, per station.
 *
 * Statuses map to HTTP honestly: unrecognised audio is a 200 (`matched: false`)
 * because the call succeeded, a used-up quota is a 429 with `Retry-After`, and
 * a provider failure is a 502.
 */
export const dynamic = "force-dynamic";

async function findStation(idOrSlug: string) {
  const rows = await db()
    .select()
    .from(stations)
    .where(
      /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(idOrSlug)
        ? eq(stations.id, idOrSlug)
        : eq(stations.slug, idOrSlug)
    )
    .limit(1);
  return rows[0] ?? null;
}

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const st = await findStation(id);
  if (!st) return Response.json({ error: "Station not found." }, { status: 404 });

  const provider = await recognitionProvider();
  const known = provider ? cachedRecognition(st.id) : null;
  return Response.json({
    configured: provider !== null,
    provider,
    status: known ? known.status : "idle",
    result: known && known.status === "matched" ? known.result : null,
    cached: Boolean(known),
    error: null,
    sampleSeconds: SAMPLE_SECONDS,
    onAir: null,
    station: { id: st.id, name: st.name, slug: st.slug, kind: st.kind },
  });
}

export async function POST(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const st = await findStation(id);
  if (!st) return Response.json({ error: "Station not found." }, { status: 404 });

  const provider = await recognitionProvider();
  if (!provider) {
    return Response.json(
      {
        configured: false,
        provider: null,
        status: "unconfigured",
        result: null,
        cached: false,
        error:
          "Song recognition is not configured — add a Shazam (RapidAPI) key or an AudD token in Admin → Server settings.",
        sampleSeconds: SAMPLE_SECONDS,
        onAir: null,
      },
      { status: 503 }
    );
  }

  const outcome = await recognizeStation(st, { fresh: true });
  // The engine's own title is the useful comparison: an untagged stream shows
  // nothing there, while a mis-tagged one shows something different.
  const now = await getNowPlaying(st);
  const retryAfter = outcome.status === "cooling" ? outcome.retryAfterSeconds : null;
  const payload = {
    configured: true,
    provider,
    status: outcome.status,
    result: outcome.status === "matched" ? outcome.result : null,
    cached: outcome.status === "matched" || outcome.status === "no-match" ? outcome.cached : false,
    error: outcome.status === "error" ? outcome.error : null,
    retryAfterSeconds: retryAfter,
    sampleSeconds: SAMPLE_SECONDS,
    onAir: now.title,
    station: { id: st.id, name: st.name, slug: st.slug, kind: st.kind },
  };

  const status =
    outcome.status === "cooling" ? 429 : outcome.status === "error" ? 502 : 200;
  const headers: Record<string, string> = {};
  if (retryAfter !== null) headers["Retry-After"] = String(retryAfter);
  return Response.json(payload, { status, headers });
}
