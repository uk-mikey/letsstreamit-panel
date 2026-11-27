import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { getNowPlaying } from "@/lib/nowplaying";
import { parseNowTitle } from "@/lib/lastfm";
import {
  acoustidKey,
  acoustidLookup,
  chromaprintAvailable,
  fingerprintBuffer,
  musicbrainzAvailable,
  searchRecording,
  acoustidAllowed,
  type MbTrack,
} from "@/lib/musicbrainz";
import { captureStreamSample, stationStreamUrl } from "@/lib/shazam";

/**
 * Public, per-station music metadata (MusicBrainz + Cover Art Archive, with
 * AcoustID as a free last resort).
 *
 * Why an endpoint rather than a server-side fetch on the station page: the card
 * polls while a station plays, and MusicBrainz allows **one request per second
 * per client**. Resolving on the server and caching means every listener on a
 * station shares one lookup per track, instead of one per browser tab.
 *
 * What it does, in order:
 *
 *   1. Resolves the query from `?artist=`/`?track=`/`?album=`, or from the
 *      engine's on-air title. Nothing to look up returns `match: null` with the
 *      reason, not an error.
 *   2. Asks MusicBrainz for the best recording — album, year, label, ISRC,
 *      genres and the Cover Art Archive front cover.
 *   3. **Only when the engine reported no title at all** and AcoustID is
 *      configured (`ACOUSTID_API_KEY` + Chromaprint on the server), it samples
 *      the station's own stream, fingerprints it and asks AcoustID. That is a
 *      free identification path, which is exactly the case where the paid
 *      recognisers are not configured and the metadata is missing.
 *
 * Statuses are honest: a lookup that finds nothing is a 200 with `match: null`;
 * a MusicBrainz failure is a 502 with the reason, because a card that silently
 * shows nothing when the database is down teaches nobody anything.
 */
export const dynamic = "force-dynamic";

/** One AcoustID attempt per station per window — the sample costs 12s of audio. */
const acoustidGuard = new Map<string, number>();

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

type AcoustidReport = {
  /** True when a key *and* Chromaprint are present. */
  enabled: boolean;
  /** True when the key is set but the server cannot fingerprint. */
  needsChromaprint: boolean;
  used: boolean;
  error: string | null;
};

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const st = await findStation(id);
  if (!st) return Response.json({ error: "Station not found." }, { status: 404 });

  const sp = new URL(req.url).searchParams;
  const artistParam = (sp.get("artist") || "").trim().slice(0, 120);
  const trackParam = (sp.get("track") || "").trim().slice(0, 160);
  const albumParam = (sp.get("album") || "").trim().slice(0, 160);

  const key = await acoustidKey();
  const chromaprint = chromaprintAvailable();
  const acoustid: AcoustidReport = {
    enabled: Boolean(key) && chromaprint,
    needsChromaprint: Boolean(key) && !chromaprint,
    used: false,
    error: null,
  };

  const now = await getNowPlaying(st);
  const parsed = now.title ? parseNowTitle(now.title) : { artist: null, track: null };
  // A title that came from the played file carries the artist separately, and
  // the file also knows its album — both beat splitting one engine string apart.
  const artist = artistParam || parsed.artist || now.artist || "";
  const track = artistParam ? trackParam : parsed.track || trackParam;
  const album = albumParam || now.album || "";

  const noTitle = !track;
  if (noTitle && !acoustid.enabled) {
    // Offline or an untagged stream, and no free identifier available: this is
    // an answer, not a failure.
    return Response.json({
      available: musicbrainzAvailable(),
      source: now.title,
      query: { artist: null, track: null, album: null },
      match: null,
      acoustid,
      recognizedFrom: null,
      error: null,
    });
  }

  let match: MbTrack | null = null;
  let error: string | null = null;
  let recognizedFrom: "musicbrainz" | "acoustid" | null = null;

  try {
    if (!noTitle) {
      match = await searchRecording(artist, track, { album });
      recognizedFrom = match ? "musicbrainz" : null;
    }
  } catch (err) {
    error = (err as Error).message;
  }

  // AcoustID, only where nothing else could answer and only once a minute: the
  // sample pulls ~12s of audio out of the station's own engine.
  if (!match && noTitle && acoustid.enabled) {
    const last = acoustidGuard.get(st.id) ?? 0;
    if (!acoustidAllowed(Date.now(), last)) {
      acoustid.error = "Fingerprint lookup is cooling down — try again in a moment.";
    } else {
      acoustidGuard.set(st.id, Date.now());
      acoustid.used = true;
      try {
        const sample = await captureStreamSample(stationStreamUrl(st));
        const fp = await fingerprintBuffer(sample.audio);
        match = await acoustidLookup(fp);
        recognizedFrom = match ? "acoustid" : null;
        if (!match) acoustid.error = "AcoustID did not recognise that audio.";
      } catch (err) {
        acoustid.error = (err as Error).message || "The fingerprint lookup failed.";
      }
    }
  }

  const status = !match && error ? 502 : 200;
  return Response.json(
    {
      available: musicbrainzAvailable(),
      source: now.title,
      query: { artist: artist || null, track: track || null, album: album || null },
      match,
      acoustid,
      recognizedFrom,
      error,
    },
    { status }
  );
}
