import { NextRequest } from "next/server";
import { and, desc, eq, gte } from "drizzle-orm";
import { db } from "@/lib/db";
import { listenerStats, stations } from "@/lib/schema";
import { getCurrentUser } from "@/lib/auth";
import { keyMayAccessStation, resolveApiKey } from "@/lib/apikeys";
import { getNowPlaying } from "@/lib/nowplaying";
import { recentTracks, topTracks } from "@/lib/history";
import { stationShows } from "@/lib/schedule";

/**
 * Public JSON API (F20). Now-playing is open; `?view=history` and
 * `?view=stats` require a valid API key (Authorization: Bearer lsi_…) with the
 * matching scope and access to the station — or the owner's own session, so the
 * dashboard can read the same document it hands to customers.
 *
 * The three views are the ones the API console documents
 * (`src/lib/api-console-shared.ts`); a view that is offered there but not
 * answered here is the bug this route used to have (`stats` was listed in the
 * error message and in no `if` branch at all).
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Views that need a key/session, and the scope each one needs. */
const GUARDED_VIEWS: Record<string, string> = { history: "history", stats: "stats" };

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const url = new URL(req.url);
  const rows = await db().select().from(stations).where(eq(stations.id, id)).limit(1);
  const st = rows[0];
  if (!st) return Response.json({ error: "Station not found." }, { status: 404 });

  const view = url.searchParams.get("view") || "nowplaying";

  if (view === "nowplaying") {
    const np = await getNowPlaying(st);
    return Response.json({
      station: { id: st.id, name: st.name, slug: st.slug, tagline: st.tagline, kind: st.kind },
      nowplaying: np,
      shows: (await stationShows(st.id)).map((s) => ({
        title: s.title,
        dj: s.djName,
        dayOfWeek: s.dayOfWeek,
        startMinute: s.startMinute,
        endMinute: s.endMinute,
      })),
    });
  }

  const requiredScope = GUARDED_VIEWS[view];
  if (!requiredScope) {
    return Response.json(
      { error: `Unknown view. Use ${["nowplaying", ...Object.keys(GUARDED_VIEWS)].join(", ")}.` },
      { status: 400 }
    );
  }

  // Everything below needs a key — or the owner's own session.
  const principal = await resolveApiKey(req.headers, url);
  const session = await getCurrentUser();
  const ownerOk = !!session && (session.role === "admin" || session.id === st.userId);
  if (!principal && !ownerOk) {
    return Response.json(
      { error: "An API key is required: Authorization: Bearer lsi_…" },
      { status: 401 }
    );
  }
  if (principal && !ownerOk && (!keyMayAccessStation(principal, st) || !principal.scopes.has(requiredScope))) {
    return Response.json(
      { error: `This key may not read ${view} — it needs the “${requiredScope}” scope and access to this station.` },
      { status: 403 }
    );
  }

  if (view === "history") {
    return Response.json({
      recent: await recentTracks(st.id, 50),
      top: await topTracks(st.id, 30, 20),
    });
  }

  // stats: listener samples for the window plus the all-time peak. The window is
  // clamped like the dashboard's own chart route (1–168 hours) so a caller
  // cannot ask for every row in the table.
  const hours = Number(url.searchParams.get("hours") || 24);
  const since = new Date(Date.now() - Math.min(Math.max(Number.isFinite(hours) ? hours : 24, 1), 168) * 60 * 60 * 1000);
  const samples = await db()
    .select({ ts: listenerStats.ts, listeners: listenerStats.listeners, peak: listenerStats.peak })
    .from(listenerStats)
    .where(and(eq(listenerStats.stationId, st.id), gte(listenerStats.ts, since)))
    .orderBy(listenerStats.ts)
    .limit(2000);
  const peakRow = await db()
    .select({ peak: listenerStats.peak })
    .from(listenerStats)
    .where(eq(listenerStats.stationId, st.id))
    .orderBy(desc(listenerStats.peak))
    .limit(1);

  return Response.json({
    station: { id: st.id, name: st.name, slug: st.slug },
    hours: Math.min(Math.max(Number.isFinite(hours) ? hours : 24, 1), 168),
    stats: samples,
    allTimePeak: peakRow[0]?.peak ?? 0,
  });
}
