import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { getNowPlaying } from "@/lib/nowplaying";
import { splitTitle } from "@/lib/history";
import {
  badgeOptionsFromQuery,
  badgeState,
  trackBadgeSvg,
} from "@/lib/track-badge";

export const dynamic = "force-dynamic";

/**
 * Headers every badge response carries. The SVG is served as a document a
 * browser may open directly, so it gets the tightest possible policy: nothing it
 * contains can load or run anything. `Cross-Origin-Resource-Policy: cross-origin`
 * is what lets a station embed it from its own domain.
 */
const SVG_HEADERS = {
  "Content-Type": "image/svg+xml; charset=utf-8",
  "Content-Security-Policy": "default-src 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "cross-origin",
  "Access-Control-Allow-Origin": "*",
  // Shorter than the status badge: the track changes far more often than
  // whether the station is on air, and half a minute still spares the panel a
  // request per page view.
  "Cache-Control": "public, max-age=30, s-maxage=30",
};

/**
 * The station's now-playing badge, as SVG (src/lib/track-badge.ts).
 *
 * Public and embeddable, like the status badge next to it:
 *   <img src="https://panel/api/stations/<id>/now-playing-badge" alt="Now playing">
 * Query options: `style=dark|light`, `size=full|compact`, `label=0` (hide the
 * station name). Unknown values fall back to the defaults; a bad option never
 * turns into an error image.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const uuid = /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(id);
  const rows = await db()
    .select()
    .from(stations)
    .where(uuid ? eq(stations.id, id) : eq(stations.slug, id))
    .limit(1);
  const st = rows[0];
  const options = badgeOptionsFromQuery(new URL(req.url).searchParams);

  if (!st) {
    return new Response(
      trackBadgeSvg({
        state: { kind: "offline", line1: "Station not found", line2: "" },
        stationName: "LetsStreamIt",
        accent: null,
        ...options,
        label: false,
      }),
      { status: 404, headers: SVG_HEADERS }
    );
  }

  const running = st.status === "running";
  // A stopped station is not asked at all: an engine that is down would only
  // wait for a timeout, and the answer is already known.
  const now = running ? await getNowPlaying(st) : null;

  // Engines usually send one "Artist - Title" string; a file's tags come split.
  let title = now?.title ?? null;
  let artist = now?.artist ?? null;
  if (title && !artist) {
    const parts = splitTitle(title);
    title = parts.title;
    artist = parts.artist;
  }

  return new Response(
    trackBadgeSvg({
      state: badgeState({ running, title, artist }),
      stationName: st.name,
      accent: st.accent,
      ...options,
    }),
    { headers: SVG_HEADERS }
  );
}
