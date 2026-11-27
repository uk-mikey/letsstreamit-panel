import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { getNowPlaying } from "@/lib/nowplaying";
import { parseNowTitle } from "@/lib/lastfm";
import { findLyrics, lyricsAvailable, type Lyrics } from "@/lib/lyrics";

/**
 * Public, per-station lyrics for the on-air track (LRCLIB).
 *
 * Same shape as the Last.fm and metadata endpoints on purpose: the query comes
 * from `?artist=`/`?track=`/`?album=`/`?duration=`, or from the engine's
 * on-air title, and the answer is cached in the lyrics client for 15 minutes —
 * which is what keeps a page full of listeners from becoming a page full of
 * upstream requests.
 *
 * "There are no lyrics for this" is a 200 with `match: null` and a reason on it;
 * a key-free service that cannot be reached is a 502, so the card can tell
 * "nothing found" apart from "we could not ask".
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

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const st = await findStation(id);
  if (!st) return Response.json({ error: "Station not found." }, { status: 404 });

  const sp = new URL(req.url).searchParams;
  const artistParam = (sp.get("artist") || "").trim().slice(0, 120);
  const trackParam = (sp.get("track") || "").trim().slice(0, 160);
  const albumParam = (sp.get("album") || "").trim().slice(0, 160);
  const durationParam = Number(sp.get("duration") || "");
  const duration = Number.isFinite(durationParam) && durationParam > 0 ? durationParam : null;

  const now = await getNowPlaying(st);
  const parsed = now.title ? parseNowTitle(now.title) : { artist: null, track: null };
  // When the title came from the played file, the panel already knows the
  // artist, the album and the real duration — better than splitting one engine
  // string, and the duration is what stops a remix answering with studio words.
  const artist = artistParam || parsed.artist || now.artist || "";
  const track = artistParam ? trackParam : parsed.track || trackParam;
  const album = albumParam || now.album || null;
  const trackDuration = duration ?? now.durationSecs;

  if (!track) {
    // Off air, or the engine sends no title: nothing to look up yet.
    return Response.json({
      available: lyricsAvailable(),
      source: now.title,
      query: { artist: null, track: null, album: null },
      match: null,
      instrumental: false,
      error: null,
    });
  }

  let match: Lyrics | null = null;
  let error: string | null = null;
  try {
    match = await findLyrics({ artist, title: track, album, durationSecs: trackDuration });
  } catch (err) {
    error = (err as Error).message;
  }

  return Response.json(
    {
      available: lyricsAvailable(),
      source: now.title,
      query: { artist: artist || null, track, album },
      match,
      // Hoisted for the card, which is what a listener sees first.
      instrumental: match?.instrumental ?? false,
      error,
    },
    { status: !match && error ? 502 : 200 }
  );
}
