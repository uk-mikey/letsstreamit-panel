import { getSettings } from "./settings";

/**
 * Last.fm API client (https://www.last.fm/api).
 *
 * Used per station: the on-air "Artist - Title" from the engine is resolved to
 * artist bio, images, tags and top tracks (plus album art for the track) on the
 * station's public page and dashboard. Key comes from LASTFM_API_KEY or the
 * Admin → Server settings value (`lastfm_api_key`) — read per call, never cached
 * (see lastfmKey). API **responses** are cached in-process for 15 minutes to
 * stay well under Last.fm's rate limits; that cache is keyed per lookup and is
 * what has a TTL, not the key.
 */

const API_URL = "https://ws.audioscrobbler.com/2.0/";
const CACHE_TTL = 15 * 60_000;
const CACHE_MAX = 300;

export type LfmTrack = {
  name: string;
  artist: string;
  url: string;
  album: string | null;
  image: string | null;
  listeners: number | null;
};

export type LfmArtist = {
  name: string;
  url: string;
  image: string | null;
  bio: string;
  tags: string[];
  listeners: number | null;
  topTracks: LfmTrack[];
};

export type ParsedTitle = { artist: string | null; track: string | null };

export class LastfmError extends Error {}

// ---------------------------------------------------------------------------
// Key
// ---------------------------------------------------------------------------

/**
 * API key: env LASTFM_API_KEY wins, then Admin → Server settings.
 *
 * **Read on every call, deliberately uncached.** A 60-second TTL here was the
 * obvious thing to write and it was wrong, in the same way it was wrong for the
 * Turnstile keys: Next compiles an API route and a page into separate module
 * instances, so the invalidation that ran in the admin settings route never
 * reached the instance a station page reads. The result was that a key saved in
 * the panel took up to a minute to take effect — and a key *removed* there kept
 * being used for that minute. This is one indexed lookup on the settings table,
 * next to a network round trip to Last.fm; being current is worth much more
 * than saving it.
 */
export async function lastfmKey(): Promise<string> {
  const env = (process.env.LASTFM_API_KEY || "").trim();
  if (env) return env;
  try {
    const stored = await getSettings(["lastfm_api_key"]);
    return (stored.lastfm_api_key || "").trim();
  } catch {
    // A database hiccup must not take a page down with it: treated as unset,
    // which hides the artist card exactly as an unconfigured install does.
    return "";
  }
}

export async function lastfmConfigured(): Promise<boolean> {
  return !!(await lastfmKey());
}

/** Sanity check for a key entered in the admin UI (no spaces, ≤ 64 chars). */
export function validLastfmKey(value: string): boolean {
  const s = value.trim();
  return s.length >= 1 && s.length <= 64 && /^[\x21-\x7e]+$/.test(s);
}

// ---------------------------------------------------------------------------
// Raw Last.fm response shapes (only the fields we consume)
// ---------------------------------------------------------------------------

type LfmImage = { "#text"?: string; size?: string };
type LfmTrackRaw = {
  name?: string;
  url?: string;
  listeners?: string;
  artist?: { name?: string } | string;
  album?: { title?: string } | string;
  image?: LfmImage[];
};
type LfmResponse = {
  error?: number;
  message?: string;
  artist?: {
    name?: string;
    url?: string;
    listeners?: string;
    bio?: { summary?: string; content?: string };
    image?: LfmImage[];
    tags?: { tag?: { name?: string }[] };
  };
  toptracks?: { track?: LfmTrackRaw[] };
  track?: LfmTrackRaw;
};

// ---------------------------------------------------------------------------
// Cache + transport
// ---------------------------------------------------------------------------

type CacheEntry = { exp: number; value: unknown };
const cache = new Map<string, CacheEntry>();

async function cached<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && hit.exp > Date.now()) return hit.value as T;
  if (cache.size >= CACHE_MAX) {
    const now = Date.now();
    for (const [k, e] of cache) if (e.exp <= now) cache.delete(k);
    while (cache.size >= CACHE_MAX) {
      const first = cache.keys().next().value;
      if (first === undefined) break;
      cache.delete(first);
    }
  }
  const value = await fn();
  cache.set(key, { exp: Date.now() + CACHE_TTL, value });
  return value;
}

async function lfm(method: string, params: Record<string, string>): Promise<LfmResponse> {
  const key = await lastfmKey();
  if (!key) {
    throw new LastfmError("Last.fm is not configured — add an API key in Admin → Server settings.");
  }
  const qs = new URLSearchParams({ method, api_key: key, format: "json", ...params });
  let res: Response;
  try {
    res = await fetch(`${API_URL}?${qs.toString()}`, {
      signal: AbortSignal.timeout(8000),
      cache: "no-store",
    });
  } catch (err) {
    throw new LastfmError(`Could not reach Last.fm (${(err as Error).message || "network error"}).`);
  }
  let data: LfmResponse;
  try {
    data = (await res.json()) as LfmResponse;
  } catch {
    throw new LastfmError(`Last.fm returned HTTP ${res.status}.`);
  }
  if (typeof data.error === "number") {
    const msg = (data.message || "").trim();
    if (data.error === 10 || data.error === 4 || /api key/i.test(msg)) {
      throw new LastfmError("Last.fm rejected the API key — check it in Admin → Server settings.");
    }
    if (data.error === 29) {
      throw new LastfmError("Last.fm rate limit reached — try again in a minute.");
    }
    if (/not found|no artist/i.test(msg)) return { ...data, artist: undefined };
    throw new LastfmError(msg || `Last.fm error ${data.error}.`);
  }
  return data;
}

// ---------------------------------------------------------------------------
// Parsing helpers
// ---------------------------------------------------------------------------

function stripHtml(html: string): string {
  return html
    .replace(/<a\b[^>]*>[\s\S]*?<\/a>/gi, "") // drop inline links ("Read more on Last.fm")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  return text.slice(0, max).replace(/\s+\S*$/, "") + "…";
}

function pickImage(images?: LfmImage[]): string | null {
  if (!images || images.length === 0) return null;
  for (const size of ["mega", "extralarge", "large", "medium", "small"]) {
    const hit = images.find((i) => i.size === size && i["#text"]);
    if (hit) return hit["#text"] || null;
  }
  return images.find((i) => i["#text"])?.["#text"] || null;
}

function num(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && !Number.isNaN(Number(v))) return Number(v);
  return null;
}

function artistName(v: LfmTrackRaw["artist"]): string {
  if (typeof v === "string") return v;
  return v?.name || "";
}

function albumTitle(v: LfmTrackRaw["album"]): string | null {
  if (typeof v === "string") return v || null;
  return v?.title || null;
}

function toTrack(t: LfmTrackRaw): LfmTrack | null {
  const name = (t.name || "").trim();
  if (!name) return null;
  return {
    name,
    artist: artistName(t.artist),
    url: t.url || "",
    album: albumTitle(t.album),
    image: pickImage(t.image),
    listeners: num(t.listeners),
  };
}

/**
 * Split an engine now-playing title into artist + track.
 * Most sources send "Artist - Title"; without a separator the whole string is
 * kept as the track and no artist lookup happens.
 */
export function parseNowTitle(title: string): ParsedTitle {
  const t = title.trim();
  const m = /^(.+?)\s+[-–—]\s+(.+)$/.exec(t);
  if (m) return { artist: m[1].trim() || null, track: m[2].trim() || null };
  return { artist: null, track: t || null };
}

// ---------------------------------------------------------------------------
// API methods (each cached 15 min)
// ---------------------------------------------------------------------------

/** Artist profile: bio, image, tags, listeners. Null when Last.fm has no such artist. */
export async function artistInfo(artist: string): Promise<LfmArtist | null> {
  const query = artist.trim();
  if (!query) return null;
  return cached(`artist:${query.toLowerCase()}`, async () => {
    const data = await lfm("artist.getInfo", { artist: query, autocorrect: "1" });
    const a = data.artist;
    if (!a || typeof a.name !== "string" || !a.name) return null;
    const rawBio = a.bio?.summary || a.bio?.content || "";
    return {
      name: a.name,
      url: a.url || "",
      image: pickImage(a.image),
      bio: clip(stripHtml(rawBio), 700),
      tags: (a.tags?.tag || []).map((t) => t.name || "").filter(Boolean).slice(0, 6),
      listeners: num(a.listeners),
      topTracks: [],
    };
  });
}

/** Top tracks for an artist (used for the "popular tracks" list on the card). */
export async function topTracks(artist: string): Promise<LfmTrack[]> {
  const query = artist.trim();
  if (!query) return [];
  return cached(`tracks:${query.toLowerCase()}`, async () => {
    const data = await lfm("artist.getTopTracks", { artist: query, autocorrect: "1", limit: "5" });
    const list = data.toptracks?.track;
    const arr = Array.isArray(list) ? list : list ? [list] : [];
    return arr.map(toTrack).filter((t): t is LfmTrack => t !== null).slice(0, 5);
  });
}

/** Track details (album art, album title) for the on-air song. */
export async function trackInfo(artist: string, track: string): Promise<LfmTrack | null> {
  const a = artist.trim();
  const t = track.trim();
  if (!a || !t) return null;
  return cached(`track:${a.toLowerCase()}:${t.toLowerCase()}`, async () => {
    const data = await lfm("track.getInfo", { artist: a, track: t, autocorrect: "1" });
    return data.track ? toTrack(data.track) : null;
  });
}
