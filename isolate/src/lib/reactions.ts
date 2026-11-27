import { and, desc, eq, gte, sql } from "drizzle-orm";
import { db } from "./db";
import { stations, trackHistory, trackReactions } from "./schema";
import { splitTitle } from "./history";
import {
  aggregatePlays,
  clampLimit,
  cleanText,
  MAX_ARTIST,
  MAX_TITLE,
  normalizeTrackKey,
  rankBoard,
  type BoardRow,
} from "./hype";

/**
 * Listener "hype" and the charts built from it (features: station charts).
 *
 * The pure work — normalising a track key, ranking a board, joining the played
 * and hyped boards — lives in src/lib/hype.ts so it can be tested without a
 * database. This module is the storage half:
 *
 *   - one row per (station, listener, track): a listener cannot inflate a chart
 *     by tapping twice, and un-hyping deletes the row rather than leaving a
 *     tombstone that a later re-hype would double-count;
 *   - hyped counts are therefore *distinct listeners*, while played counts are
 *     *airings* — the two boards say different things and are never summed.
 */

/** How far back a played board is willing to scan before counting. */
const HISTORY_SCAN = 2000;

/** A track as this module works with it: display copy plus its chart identity. */
export type TrackRef = { trackKey: string; title: string; artist: string };

/**
 * Build a chart identity from a title/artist pair. Returns null when there is
 * no usable title, so callers can reject an empty hype instead of writing a row
 * whose key is just the artist separator.
 */
export function trackRef(title: string, artist?: string | null): TrackRef | null {
  const cleanTitle = cleanText(title, MAX_TITLE);
  if (!cleanTitle) return null;
  const cleanArtist = cleanText(artist ?? "", MAX_ARTIST);
  return {
    trackKey: normalizeTrackKey(cleanTitle, cleanArtist),
    title: cleanTitle,
    artist: cleanArtist,
  };
}

/**
 * Build a chart identity from whatever the streaming server reports, which for
 * an AutoDJ mount is one string — "Artist - Title". Reuses the same splitter
 * the history recorder uses, so a hyped track and a played track land on the
 * same key.
 */
export function trackRefFromRaw(raw: string): TrackRef | null {
  const { artist, title } = splitTitle(raw);
  return trackRef(title, artist);
}

function since(days: number): Date {
  return new Date(Date.now() - days * 86_400_000);
}

/**
 * Most-played tracks for a station over a window, counted by chart key. History
 * rows are flat (one per airing) and the scan is bounded, so the count happens
 * in memory against the same normalisation the hype board uses.
 */
export async function playedBoard(
  stationId: string,
  days = 7,
  limit = 10
): Promise<BoardRow[]> {
  const rows = await db()
    .select({ title: trackHistory.title, artist: trackHistory.artist })
    .from(trackHistory)
    .where(and(eq(trackHistory.stationId, stationId), gte(trackHistory.startedAt, since(days))))
    .orderBy(desc(trackHistory.startedAt))
    .limit(HISTORY_SCAN);
  return aggregatePlays(rows, limit);
}

/** Most-hyped tracks for a station: one vote per listener per track. */
export async function hypedBoard(
  stationId: string,
  days = 7,
  limit = 10
): Promise<BoardRow[]> {
  const rows = await db()
    .select({
      trackKey: trackReactions.trackKey,
      title: sql<string>`min(${trackReactions.title})`,
      artist: sql<string>`min(${trackReactions.artist})`,
      count: sql<number>`count(*)::int`,
    })
    .from(trackReactions)
    .where(
      and(eq(trackReactions.stationId, stationId), gte(trackReactions.createdAt, since(days)))
    )
    .groupBy(trackReactions.trackKey)
    .orderBy(sql`count(*) desc`)
    .limit(clampLimit(limit));
  return rankBoard(rows, limit);
}

/** How many listeners have hyped this track on this station (all time). */
export async function hypeCount(stationId: string, trackKey: string): Promise<number> {
  if (!trackKey) return 0;
  const rows = await db()
    .select({ count: sql<number>`count(*)::int` })
    .from(trackReactions)
    .where(and(eq(trackReactions.stationId, stationId), eq(trackReactions.trackKey, trackKey)));
  return rows[0]?.count ?? 0;
}

/** Whether this listener has already hyped the track. */
export async function hasHype(
  stationId: string,
  userId: string,
  trackKey: string
): Promise<boolean> {
  if (!trackKey) return false;
  const rows = await db()
    .select({ id: trackReactions.id })
    .from(trackReactions)
    .where(
      and(
        eq(trackReactions.stationId, stationId),
        eq(trackReactions.userId, userId),
        eq(trackReactions.trackKey, trackKey)
      )
    )
    .limit(1);
  return rows.length > 0;
}

/**
 * The chart keys of what this station recently put on air — the set a hype is
 * allowed to name, so a listener cannot invent chart rows for songs the station
 * has never played.
 */
export async function recentTrackKeys(stationId: string, limit = 10): Promise<Set<string>> {
  const rows = await db()
    .select({ title: trackHistory.title, artist: trackHistory.artist })
    .from(trackHistory)
    .where(eq(trackHistory.stationId, stationId))
    .orderBy(desc(trackHistory.startedAt))
    .limit(clampLimit(limit, 10));
  const keys = new Set<string>();
  for (const row of rows) {
    const ref = trackRef(row.title, row.artist);
    if (ref) keys.add(ref.trackKey);
  }
  return keys;
}

/**
 * Add or remove this listener's hype. `on` forces the direction (the UI sends
 * it so a double-click cannot flip the state twice); when omitted the call is a
 * plain toggle. The returned count is re-read from the database, so the number
 * the button shows is always the stored one.
 *
 * `changed` reports whether a row was actually inserted or deleted. The rate
 * limit's ledger is written from that flag rather than from the request, so a
 * repeated hype or a spurious un-hype costs the listener nothing.
 */
export async function toggleHype(opts: {
  stationId: string;
  userId: string;
  track: TrackRef;
  on?: boolean;
}): Promise<{ liked: boolean; count: number; changed: boolean }> {
  const { stationId, userId, track } = opts;
  const liked = opts.on ?? !(await hasHype(stationId, userId, track.trackKey));

  let changed = false;
  if (liked) {
    const inserted = await db()
      .insert(trackReactions)
      .values({
        stationId,
        userId,
        trackKey: track.trackKey,
        title: track.title,
        artist: track.artist,
      })
      .onConflictDoNothing()
      .returning({ id: trackReactions.id });
    changed = inserted.length > 0;
  } else {
    const removed = await db()
      .delete(trackReactions)
      .where(
        and(
          eq(trackReactions.stationId, stationId),
          eq(trackReactions.userId, userId),
          eq(trackReactions.trackKey, track.trackKey)
        )
      )
      .returning({ id: trackReactions.id });
    changed = removed.length > 0;
  }
  return { liked, count: await hypeCount(stationId, track.trackKey), changed };
}

/** The hype card's first paint — see `hypeSnapshot`. */
export type HypeSnapshot = {
  track: TrackRef | null;
  count: number;
  hyped: boolean;
  total: number;
  listeners: number;
  windowDays: number;
};

/**
 * Everything the hype button needs to render correctly on the server pass:
 * the track on air, how many listeners hyped it, whether this one did, and the
 * window totals.
 *
 * The client component is seeded with this and then *polls* for changes, the
 * same way the player is seeded with the initial now-playing values — so the
 * first paint is real data instead of a spinner.
 */
export async function hypeSnapshot(opts: {
  stationId: string;
  nowPlayingTitle: string | null;
  userId?: string | null;
  days?: number;
}): Promise<HypeSnapshot> {
  const days = opts.days ?? 7;
  const track = opts.nowPlayingTitle ? trackRefFromRaw(opts.nowPlayingTitle) : null;
  const [count, hyped, totals] = await Promise.all([
    track ? hypeCount(opts.stationId, track.trackKey) : Promise.resolve(0),
    track && opts.userId
      ? hasHype(opts.stationId, opts.userId, track.trackKey)
      : Promise.resolve(false),
    hypeTotals(opts.stationId, days),
  ]);
  return { track, count, hyped, total: totals.hypes, listeners: totals.listeners, windowDays: days };
}

/** Hype activity for a station: hypes cast and distinct listeners behind them. */
export async function hypeTotals(
  stationId: string,
  days = 7
): Promise<{ hypes: number; listeners: number }> {
  const rows = await db()
    .select({
      hypes: sql<number>`count(*)::int`,
      listeners: sql<number>`count(distinct ${trackReactions.userId})::int`,
    })
    .from(trackReactions)
    .where(
      and(eq(trackReactions.stationId, stationId), gte(trackReactions.createdAt, since(days)))
    );
  return rows[0] ?? { hypes: 0, listeners: 0 };
}

// ---------------------------------------------------------------------------
// Panel-wide views (Admin → System overview)
// ---------------------------------------------------------------------------

export type NetworkHypeRow = {
  stationId: string;
  stationName: string;
  stationSlug: string | null;
  trackKey: string;
  title: string;
  artist: string;
  count: number;
};

/**
 * The panel's most-hyped tracks, per station. Grouped by station *and* track
 * rather than by track alone: an admin looking at this wants to know which
 * station a song took off on, and two stations playing the same song are a
 * different fact from one station playing it twice as much.
 */
export async function networkHype(days = 7, limit = 10): Promise<NetworkHypeRow[]> {
  const rows = await db()
    .select({
      stationId: trackReactions.stationId,
      stationName: stations.name,
      stationSlug: stations.slug,
      trackKey: trackReactions.trackKey,
      title: sql<string>`min(${trackReactions.title})`,
      artist: sql<string>`min(${trackReactions.artist})`,
      count: sql<number>`count(*)::int`,
    })
    .from(trackReactions)
    .innerJoin(stations, eq(trackReactions.stationId, stations.id))
    .where(gte(trackReactions.createdAt, since(days)))
    .groupBy(trackReactions.stationId, stations.name, stations.slug, trackReactions.trackKey)
    .orderBy(sql`count(*) desc`)
    .limit(clampLimit(limit));
  return rows;
}

export type BusyStationRow = {
  stationId: string;
  name: string;
  slug: string | null;
  hypes: number;
  listeners: number;
};

/** Stations ranked by listener engagement over the window. */
export async function busiestStations(days = 7, limit = 8): Promise<BusyStationRow[]> {
  return db()
    .select({
      stationId: trackReactions.stationId,
      name: stations.name,
      slug: stations.slug,
      hypes: sql<number>`count(*)::int`,
      listeners: sql<number>`count(distinct ${trackReactions.userId})::int`,
    })
    .from(trackReactions)
    .innerJoin(stations, eq(trackReactions.stationId, stations.id))
    .where(gte(trackReactions.createdAt, since(days)))
    .groupBy(trackReactions.stationId, stations.name, stations.slug)
    .orderBy(sql`count(*) desc`)
    .limit(clampLimit(limit, 8));
}

/** Panel-wide hype totals: hypes cast, listeners behind them, stations reached. */
export async function networkHypeTotals(
  days = 7
): Promise<{ hypes: number; listeners: number; stations: number }> {
  const rows = await db()
    .select({
      hypes: sql<number>`count(*)::int`,
      listeners: sql<number>`count(distinct ${trackReactions.userId})::int`,
      stations: sql<number>`count(distinct ${trackReactions.stationId})::int`,
    })
    .from(trackReactions)
    .where(gte(trackReactions.createdAt, since(days)));
  return rows[0] ?? { hypes: 0, listeners: 0, stations: 0 };
}

/**
 * Admin moderation: drop every hype recorded on a station. Used when a chart
 * has been gamed (a listener trading accounts) or when a station is handed to
 * someone else and should start from a clean board.
 */
export async function purgeStationHype(stationId: string): Promise<number> {
  const rows = await db()
    .delete(trackReactions)
    .where(eq(trackReactions.stationId, stationId))
    .returning({ id: trackReactions.id });
  return rows.length;
}
