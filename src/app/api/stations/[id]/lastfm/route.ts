import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { getNowPlaying } from "@/lib/nowplaying";
import {
  artistInfo,
  lastfmConfigured,
  parseNowTitle,
  topTracks,
  trackInfo,
  type LfmArtist,
  type LfmTrack,
} from "@/lib/lastfm";

/**
 * Public, per-station Last.fm lookup.
 *
 * Resolves the station's on-air "Artist - Title" (or an explicit `?artist=` /
 * `?track=` query) to artist bio, image, tags, top tracks and album art.
 * Returns `{ configured: false }` until an API key is set, so the UI can hide
 * the card. Responses are cached in the Last.fm client for 15 minutes.
 */
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const rows = await db().select().from(stations).where(eq(stations.id, id)).limit(1);
  const st = rows[0];
  if (!st) return Response.json({ error: "Station not found." }, { status: 404 });

  const configured = await lastfmConfigured();
  if (!configured) {
    return Response.json({ configured: false, source: null, artist: null, track: null });
  }

  const sp = new URL(req.url).searchParams;
  const artistParam = (sp.get("artist") || "").trim().slice(0, 100);
  const trackParam = (sp.get("track") || "").trim().slice(0, 150);

  const now = await getNowPlaying(st);
  const parsed = now.title ? parseNowTitle(now.title) : { artist: null, track: null };

  const artistName = artistParam || parsed.artist;
  const trackName = artistParam ? trackParam || null : parsed.track;

  if (!artistName) {
    // Nothing to look up (offline, or the engine sends no usable title).
    return Response.json({ configured: true, source: now.title, artist: null, track: null });
  }

  // Lookups run sequentially so a failed artist fetch still yields top tracks
  // where possible, and error text is captured in plain function scope.
  let artist: LfmArtist | null = null;
  let error: string | null = null;
  try {
    artist = await artistInfo(artistName);
  } catch (err) {
    error = (err as Error).message;
  }
  let tracks: LfmTrack[] = [];
  try {
    tracks = await topTracks(artistName);
  } catch {
    tracks = [];
  }
  const track: LfmTrack | null = trackName
    ? await trackInfo(artistName, trackName).catch(() => null)
    : null;

  if (!artist && tracks.length === 0) {
    return Response.json({
      configured: true,
      source: now.title,
      artist: null,
      track: null,
      error: error || "No Last.fm data for this artist.",
    });
  }

  return Response.json({
    configured: true,
    source: now.title,
    artist: artist ? { ...artist, topTracks: tracks } : null,
    track,
    error: artist ? null : error,
  });
}
