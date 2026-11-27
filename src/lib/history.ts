import { and, desc, eq, gte, sql } from "drizzle-orm";
import { db } from "./db";
import { listenerHits, trackHistory } from "./schema";

/**
 * Track history and per-listener geo/referrer analytics.
 *
 * History rows are recorded by the scheduler when a running station's
 * now-playing title changes (see scheduler.ts). Outbound webhooks live in
 * src/lib/webhooks.ts.
 */

/** Split a raw "Artist - Title" ICY string into parts (best effort). */
export function splitTitle(raw: string): { artist: string | null; title: string } {
  const m = /^(.{1,80}?)\s+-\s+(.{1,200})$/.exec(raw.trim());
  if (m) return { artist: m[1].trim(), title: m[2].trim() };
  return { artist: null, title: raw.trim() };
}

export type HistoryEntry = {
  id: string;
  title: string;
  artist: string | null;
  source: string;
  startedAt: Date;
};

/**
 * Record a track in history when it differs from the most recent entry.
 * Returns the inserted entry (or null when unchanged / blank).
 */
export async function recordTrack(
  st: { id: string },
  rawTitle: string,
  source: "autodj" | "live"
): Promise<HistoryEntry | null> {
  const title = rawTitle.trim();
  if (!title) return null;

  const last = await db()
    .select()
    .from(trackHistory)
    .where(eq(trackHistory.stationId, st.id))
    .orderBy(desc(trackHistory.startedAt))
    .limit(1);
  const { artist, title: clean } = splitTitle(title);
  if (last[0] && last[0].title === clean && last[0].artist === artist) return null;
  const [row] = await db()
    .insert(trackHistory)
    .values({ stationId: st.id, title: clean, artist, source })
    .returning();

  // Plugin track event (post-persistence, never blocking or failing the record).
  try {
    const { runTrackEvent } = await import("./plugins/registry");
    await runTrackEvent(st.id, st.id, title, artist, clean);
  } catch {
    /* plugins are optional */
  }

  return row as HistoryEntry;
}

/** Recently played tracks for a station. */
export async function recentTracks(stationId: string, limit = 25): Promise<HistoryEntry[]> {
  return (await db()
    .select()
    .from(trackHistory)
    .where(eq(trackHistory.stationId, stationId))
    .orderBy(desc(trackHistory.startedAt))
    .limit(limit)) as HistoryEntry[];
}

/** Most-played tracks over the given window. */
export async function topTracks(
  stationId: string,
  days = 30,
  limit = 10
): Promise<{ title: string; artist: string | null; plays: number }[]> {
  const since = new Date(Date.now() - days * 86_400_000);
  const rows = await db()
    .select({
      title: trackHistory.title,
      artist: trackHistory.artist,
      plays: sql<number>`count(*)::int`,
    })
    .from(trackHistory)
    .where(and(eq(trackHistory.stationId, stationId), gte(trackHistory.startedAt, since)))
    .groupBy(trackHistory.title, trackHistory.artist)
    .orderBy(sql`count(*) desc`)
    .limit(limit);
  return rows;
}

// ---------------------------------------------------------------------------
// Geo & referrer analytics (F17)
// ---------------------------------------------------------------------------

/**
 * Record one listener hit from request headers. Country comes from the
 * Cloudflare edge header when present, else a best-effort IP header; referrer
 * is only kept as a host to avoid storing long URLs/PII.
 */
export async function recordListenerHit(stationId: string, headers: Headers): Promise<void> {
  const country =
    headers.get("cf-ipcountry") ||
    headers.get("x-geo-country") ||
    headers.get("x-country-code") ||
    null;
  let referrer: string | null = headers.get("referer") || headers.get("referrer") || null;
  if (referrer) {
    try {
      referrer = new URL(referrer).host;
    } catch {
      referrer = referrer.slice(0, 100);
    }
    if (!referrer) referrer = null;
  }
  if (!country && !referrer) return;
  try {
    await db().insert(listenerHits).values({ stationId, country, referrer });
  } catch {
    /* analytics must never break streaming */
  }
}

/** Aggregated country/referrer breakdown for a station over the window. */
export async function listenerBreakdown(
  stationId: string,
  days = 30
): Promise<{ countries: { label: string; hits: number }[]; referrers: { label: string; hits: number }[] }> {
  const since = new Date(Date.now() - days * 86_400_000);
  const where = and(eq(listenerHits.stationId, stationId), gte(listenerHits.ts, since));
  const countries = await db()
    .select({
      label: sql<string>`coalesce(${listenerHits.country}, 'Unknown')`,
      hits: sql<number>`count(*)::int`,
    })
    .from(listenerHits)
    .where(where)
    .groupBy(sql`coalesce(${listenerHits.country}, 'Unknown')`)
    .orderBy(sql`count(*) desc`)
    .limit(12);
  const referrers = await db()
    .select({
      label: sql<string>`coalesce(${listenerHits.referrer}, 'Direct / player')`,
      hits: sql<number>`count(*)::int`,
    })
    .from(listenerHits)
    .where(where)
    .groupBy(sql`coalesce(${listenerHits.referrer}, 'Direct / player')`)
    .orderBy(sql`count(*) desc`)
    .limit(12);
  return { countries, referrers };
}

/**
 * Listener countries for one station in the last `hours`, by ISO code — the data
 * behind the live map on the station dashboard (src/components/listener-map.tsx).
 *
 * Codes are upper-cased because edge headers are not consistent about case
 * (Cloudflare sends "US", some geo proxies "us"), and hits that carry no
 * country are counted separately: the card says how many listens it could not
 * place rather than quietly drawing a smaller audience.
 */
export async function listenerCountries(
  stationId: string,
  hours = 24
): Promise<{ countries: { code: string; hits: number }[]; unlocated: number }> {
  const since = new Date(Date.now() - hours * 3_600_000);
  const rows = await db()
    .select({
      code: sql<string>`upper(coalesce(${listenerHits.country}, ''))`,
      hits: sql<number>`count(*)::int`,
    })
    .from(listenerHits)
    .where(and(eq(listenerHits.stationId, stationId), gte(listenerHits.ts, since)))
    .groupBy(sql`upper(coalesce(${listenerHits.country}, ''))`)
    .orderBy(sql`count(*) desc`)
    .limit(200);
  return {
    countries: rows.filter((row) => row.code).map((row) => ({ code: row.code, hits: row.hits })),
    unlocated: rows.find((row) => !row.code)?.hits ?? 0,
  };
}
