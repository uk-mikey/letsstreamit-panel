/**
 * Lyrics for the on-air track, from LRCLIB.
 *
 * Why this sits here: a now-playing card tells a listener what is on; lyrics
 * tell them what they are hearing. The panel already collects the artist and
 * title from the streaming engine (and from the recognisers for untagged
 * files), so the lookup is one call with data the station already has.
 *
 * LRCLIB is a free, open, no-account lyrics database — the one most open-source
 * players use. It returns plain lyrics and, where someone has contributed
 * timings, LRC-format *synced* lyrics, which is what makes the panel feel alive
 * beside a live track. It is also nicely honest about instrumentals: it marks
 * them instead of returning a blank page.
 *
 * LRCLIB asks callers to be well-behaved rather than to register — a
 * descriptive `User-Agent` and modest request volume — which this module
 * reuses from the MusicBrainz client so both services see the same identity.
 * Responses are cached in-process for 15 minutes.
 */

import { musicbrainzUserAgent } from "./musicbrainz";

const DEFAULT_BASE = "https://lrclib.net";
const CACHE_TTL_MS = 15 * 60_000;
const CACHE_MAX = 300;

export type Lyrics = {
  id: number | null;
  trackName: string | null;
  artistName: string | null;
  albumName: string | null;
  durationSecs: number | null;
  instrumental: boolean;
  /** Plain text, or null when the track has none. */
  plain: string | null;
  /** LRC text with `[mm:ss.xx]` timestamps, or null. */
  synced: string | null;
  /** Where the answer came from — an exact match or a looser search hit. */
  match: "exact" | "search";
  source: "lrclib";
  fetchedAt: number;
};

export class LyricsError extends Error {}

/** LRCLIB server: env wins, then a saved override, then the public instance. */
export async function lyricsBaseUrl(override?: string | null): Promise<string> {
  const explicit = (override || "").trim() || (process.env.LRCLIB_URL || "").trim();
  return (explicit || DEFAULT_BASE).replace(/\/+$/, "");
}

/** A saved base URL must be an http(s) origin — a typo must not reach `fetch`. */
export function validLyricsUrl(value: string): boolean {
  const s = value.trim();
  if (s === "") return true;
  try {
    const u = new URL(s);
    return (u.protocol === "http:" || u.protocol === "https:") && s.length <= 200;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Cache
// ---------------------------------------------------------------------------

type CacheEntry = { exp: number; value: Lyrics | null };
const cache = new Map<string, CacheEntry>();

/** Test hook: drop every cached answer (a miss is cached as null too). */
export function resetLyricsCache(): void {
  cache.clear();
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

function str(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t === "" ? null : t;
}

/** One LRCLIB record (from `/api/get` or one entry of `/api/search`). */
export function toLyrics(record: Record<string, unknown>, match: "exact" | "search", now = Date.now()): Lyrics | null {
  const plain = str(record.plainLyrics);
  const synced = str(record.syncedLyrics);
  const instrumental = record.instrumental === true;
  if (!plain && !synced && !instrumental) return null;
  return {
    id: typeof record.id === "number" ? record.id : null,
    trackName: str(record.trackName),
    artistName: str(record.artistName),
    albumName: str(record.albumName),
    durationSecs: typeof record.duration === "number" ? Math.round(record.duration) : null,
    instrumental,
    plain: plain ?? (synced ? stripTimestamps(synced) : null),
    synced,
    match,
    source: "lrclib",
    fetchedAt: now,
  };
}

/** Plain text from an LRC file — what to render when the timings are dropped. */
export function stripTimestamps(lrc: string): string {
  const lines = lrc
    .split(/\r?\n/)
    .map((line) => line.replace(/\[[^\]]*\]/g, "").trim())
    .filter((line) => line !== "");
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Lookup
// ---------------------------------------------------------------------------

export type LyricsQuery = {
  artist?: string | null;
  title?: string | null;
  album?: string | null;
  durationSecs?: number | null;
};

/**
 * Find lyrics for a track: an exact `/api/get` first (fast, and the only
 * endpoint that returns synced lyrics reliably), then `/api/search` when the
 * exact signature misses — a live stream often reports "Artist – Title (Remaster)"
 * or a slightly different duration, and the search endpoint forgives that.
 */
export async function findLyrics(
  query: LyricsQuery,
  opts: { fetchImpl?: typeof fetch; baseUrl?: string; now?: number } = {}
): Promise<Lyrics | null> {
  const title = (query.title || "").trim();
  const artist = (query.artist || "").trim();
  if (!title) return null;

  const base = await lyricsBaseUrl(opts.baseUrl);
  const key = `lyr:${base}:${artist.toLowerCase()}:${title.toLowerCase()}:${
    query.durationSecs ? Math.round(query.durationSecs) : ""
  }`;
  const hit = cache.get(key);
  if (hit && hit.exp > Date.now()) return hit.value;

  const value = await lookupUncached(base, { ...query, artist, title }, opts);
  if (cache.size >= CACHE_MAX) {
    const now = Date.now();
    for (const [k, e] of cache) if (e.exp <= now) cache.delete(k);
    while (cache.size >= CACHE_MAX) {
      const first = cache.keys().next().value;
      if (first === undefined) break;
      cache.delete(first);
    }
  }
  cache.set(key, { exp: Date.now() + CACHE_TTL_MS, value });
  return value;
}

async function lookupUncached(
  base: string,
  query: { artist: string; title: string; album?: string | null; durationSecs?: number | null },
  opts: { fetchImpl?: typeof fetch; now?: number }
): Promise<Lyrics | null> {
  const exact = new URL("/api/get", base);
  exact.searchParams.set("artist_name", query.artist || query.title);
  exact.searchParams.set("track_name", query.title);
  if (query.album) exact.searchParams.set("album_name", query.album);
  if (query.durationSecs) exact.searchParams.set("duration", String(Math.round(query.durationSecs)));

  const direct = await lyricsJson(exact, opts.fetchImpl);
  // LRCLIB answers 404 with `{ code: 404 }` when the exact signature is unknown.
  if (direct.status !== 404 && direct.body) {
    const record = toLyrics(direct.body as Record<string, unknown>, "exact", opts.now);
    if (record) return record;
  }

  const search = new URL("/api/search", base);
  search.searchParams.set("track_name", query.title);
  if (query.artist) search.searchParams.set("artist_name", query.artist);
  const found = await lyricsJson(search, opts.fetchImpl);
  const list = Array.isArray(found.body) ? (found.body as unknown[]) : [];
  // Prefer the entry closest to the on-air duration: a remix or a live take of
  // the same song is a different set of lyrics.
  const ranked = list
    .map((entry) => entry as Record<string, unknown>)
    .filter((entry) => typeof entry.duration === "number" || query.durationSecs == null)
    .sort((a, b) => {
      if (query.durationSecs) {
        return (
          Math.abs(Number(a.duration ?? 0) - query.durationSecs) - Math.abs(Number(b.duration ?? 0) - query.durationSecs)
        );
      }
      return 0;
    });
  for (const entry of ranked) {
    const record = toLyrics(entry, "search", opts.now);
    if (record) return record;
  }
  return null;
}

/**
 * One JSON GET. Returns `{ status, body }` rather than throwing on 404 so the
 * caller can fall back to search; throws only when the server itself is
 * unreachable, which is a real error worth surfacing.
 */
async function lyricsJson(
  url: URL,
  fetchImpl?: typeof fetch
): Promise<{ status: number; body: unknown }> {
  const ua = await musicbrainzUserAgent();
  const doFetch = fetchImpl ?? fetch;
  let res: Response;
  try {
    res = await doFetch(url.toString(), {
      headers: { Accept: "application/json", "User-Agent": ua },
      cache: "no-store",
      signal: AbortSignal.timeout(12_000),
    });
  } catch (err) {
    throw new LyricsError(`Could not reach the lyrics service (${(err as Error).message || "network error"}).`);
  }
  if (res.status === 404) return { status: 404, body: null };
  if (!res.ok) throw new LyricsError(`The lyrics service returned HTTP ${res.status}.`);
  try {
    return { status: res.status, body: await res.json() };
  } catch {
    throw new LyricsError("The lyrics service returned a response that was not JSON.");
  }
}

/** Lyrics need no account — but the operator can point at their own LRCLIB. */
export function lyricsAvailable(): boolean {
  return true;
}
