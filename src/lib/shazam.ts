/**
 * Song recognition for every station — "what is playing right now?", answered
 * by listening to the station's own audio instead of trusting its metadata.
 *
 * Why this exists next to Last.fm: the engine's `StreamTitle` is whatever the
 * source pushes. A DJ who forgets to tag a track, a relay that strips metadata
 * or an AutoDJ that writes "Streaming" leaves the panel with a title that is
 * either wrong or missing — and every station page, chart and history row is
 * built from it. Recognition is the ground truth: the panel samples a few
 * seconds of the stream it already serves and asks a fingerprinting service
 * what that audio is.
 *
 * Two providers, tried in this order:
 *
 *   1. **SoundHound** (`SOUNDHOUND_API_KEY` plus the endpoint from your
 *      SoundHound agreement). SoundHound's Music Fingerprint Identification API
 *      is licensed per agreement and has **no public endpoint** — its old
 *      developer portal (Houndify) is gone — so `SOUNDHOUND_API_URL` is part of
 *      the configuration rather than a constant here, and the provider counts
 *      as configured only when both are present. Credentials go out as
 *      `Authorization: Bearer` and `X-Api-Key`; `SOUNDHOUND_CLIENT_ID` +
 *      `SOUNDHOUND_CLIENT_KEY` are sent as identification headers when set, and
 *      a partner gateway that wants a signed request can be fronted by a proxy
 *      with the URL pointed at that.
 *   2. **Shazam** (via the RapidAPI "Shazam" endpoint) — `SHAZAM_API_KEY`, or
 *      the value saved in Admin → Server settings. Raw audio bytes go to
 *      `/songs/v2/detect`.
 *   3. **AudD** (`https://docs.audd.io`) — `AUDD_API_TOKEN`, or the saved
 *      value. The same captured sample is uploaded as a file.
 *
 * The provider is `auto` by default: the first of SoundHound, Shazam and AudD
 * that is configured. `recognition_provider` (or `RECOGNITION_PROVIDER`) pins
 * one of them instead.
 *
 * Nothing here throws because a key is missing: `recognizeStation` reports
 * `unconfigured`, and the UI hides the card.
 *
 * Two deliberate cost controls, because every recognition is a paid (or
 * quota-metered) API call and the sample has to be read from the engine:
 *
 *   - **A per-station result cache (60s).** A track lasts minutes, so a page
 *     full of listeners pressing Identify must not become a page full of API
 *     calls. A cache hit is answered with `cached: true`.
 *   - **A per-station cooldown (15s).** Cache misses closer together than this
 *     are refused with the seconds to wait, which also protects the engine from
 *     being sampled by a request loop.
 *
 * Both are in-process maps: with several panel instances each holds its own,
 * which only makes the limits more conservative per instance.
 */

import { getSettings } from "./settings";
import { isIcecast } from "./streams";
import type { StationRow } from "./types";

// ---------------------------------------------------------------------------
// Tunables
// ---------------------------------------------------------------------------

/** Seconds of audio sampled from the station. Shazam needs ~5s; 12s is safer. */
export const SAMPLE_SECONDS = 12;
/** Hard cap on captured bytes (12s of a 320 kbps stream is ~480 KB). */
export const SAMPLE_MAX_BYTES = 1_500_000;
/** Audio shorter than this means the station sent (almost) nothing. */
export const MIN_SAMPLE_BYTES = 8_192;
/** How long a result is reused for the same station. */
export const RECOGNITION_CACHE_MS = 60_000;
/** Minimum gap between two *provider calls* for the same station. */
export const RECOGNITION_COOLDOWN_MS = 15_000;
/** Providers are given this long to answer. */
export const PROVIDER_TIMEOUT_MS = 20_000;

const SHAZAM_HOST_DEFAULT = "shazam.p.rapidapi.com";
const AUDD_URL = "https://api.audd.io/";

export type RecognitionProvider = "soundhound" | "shazam" | "audd";

/** How the provider is picked when more than one is configured. */
export type RecognitionPreference = "auto" | RecognitionProvider;

/** What a successful recognition reports, in one shape for every provider. */
export type RecognitionResult = {
  provider: RecognitionProvider;
  artist: string | null;
  title: string;
  album: string | null;
  genre: string | null;
  releaseDate: string | null;
  label: string | null;
  isrc: string | null;
  artwork: string | null;
  /** The provider's own page for the track (shazam.com, or AudD's lis.tn). */
  url: string | null;
  appleMusicUrl: string | null;
  spotifyUrl: string | null;
  spotifyId: string | null;
  recognizedAt: number;
  /** How much audio the answer is based on. */
  sampleSeconds: number;
};

export type RecognitionOutcome =
  | { status: "matched"; result: RecognitionResult; cached: boolean }
  | { status: "no-match"; cached: boolean }
  | { status: "unconfigured" }
  | { status: "cooling"; retryAfterSeconds: number }
  | { status: "error"; error: string };

export class ShazamError extends Error {}

// ---------------------------------------------------------------------------
// Keys and provider selection
// ---------------------------------------------------------------------------

/**
 * One setting, read on every call.
 *
 * Deliberately uncached, for the reason spelled out in src/lib/lastfm.ts: Next
 * compiles a route handler and a page into separate module instances, so an
 * invalidation written in the admin settings route never reaches the instance a
 * station page reads. Reading the row is one indexed lookup next to a network
 * round trip — being current is worth more than saving it.
 */
async function storedSetting(key: string): Promise<string> {
  try {
    const stored = await getSettings([key]);
    return (stored[key] || "").trim();
  } catch {
    // A database hiccup must not take a station page down: treated as unset.
    return "";
  }
}

/** RapidAPI key for the Shazam endpoint: env wins, then the saved value. */
export async function shazamKey(): Promise<string> {
  const env = (process.env.SHAZAM_API_KEY || process.env.RAPIDAPI_KEY || "").trim();
  if (env) return env;
  return storedSetting("shazam_api_key");
}

/** AudD API token: env wins, then the saved value. */
export async function auddToken(): Promise<string> {
  const env = (process.env.AUDD_API_TOKEN || "").trim();
  if (env) return env;
  return storedSetting("audd_api_token");
}

/** SoundHound API key (or Houndify-style client key): env wins, then saved. */
export async function soundhoundKey(): Promise<string> {
  const env = (process.env.SOUNDHOUND_API_KEY || process.env.SOUNDHOUND_CLIENT_KEY || "").trim();
  if (env) return env;
  return storedSetting("soundhound_api_key");
}

/**
 * The SoundHound music-ID endpoint your credentials were issued for.
 *
 * Configuration rather than a constant on purpose: the API is licensed per
 * agreement, so there is no public URL to hard-code, and a guessed default
 * would turn "not set up" into a confusing 404.
 */
export async function soundhoundUrl(): Promise<string> {
  const env = (process.env.SOUNDHOUND_API_URL || "").trim();
  if (env) return env;
  return storedSetting("soundhound_api_url");
}

/** Optional Houndify-style identification headers (env only, never rendered). */
export function soundhoundClientId(): string {
  return (process.env.SOUNDHOUND_CLIENT_ID || "").trim();
}

export function soundhoundClientKey(): string {
  return (process.env.SOUNDHOUND_CLIENT_KEY || "").trim();
}

/**
 * SoundHound is usable only with both the key and the endpoint: a key alone
 * says nothing about where to send the audio.
 */
export async function soundhoundConfigured(): Promise<boolean> {
  if (!(await soundhoundKey())) return false;
  return (await soundhoundUrl()) !== "";
}

/** RapidAPI host, so a self-hosted proxy or a different gateway can be used. */
export function shazamHost(): string {
  const raw = (process.env.SHAZAM_API_HOST || "").trim() || SHAZAM_HOST_DEFAULT;
  return raw.replace(/^https?:\/\//, "").replace(/\/+$/, "");
}

/** The provider preference: env wins, then the saved value, then "auto". */
export async function recognitionPreference(): Promise<RecognitionPreference> {
  const raw = (
    (process.env.RECOGNITION_PROVIDER || "").trim() || (await storedSetting("recognition_provider"))
  ).toLowerCase();
  if (raw === "soundhound" || raw === "shazam" || raw === "audd") return raw;
  return "auto";
}

/** Every provider that is configured right now, in auto-preference order. */
export async function availableProviders(): Promise<RecognitionProvider[]> {
  const out: RecognitionProvider[] = [];
  if (await soundhoundConfigured()) out.push("soundhound");
  if (await shazamKey()) out.push("shazam");
  if (await auddToken()) out.push("audd");
  return out;
}

/**
 * Which provider a recognition would use, or null when none is configured.
 *
 * `auto` prefers SoundHound, then Shazam, then AudD — SoundHound first because
 * a station that has licensed its API means to use it. A pinned preference that
 * is not currently configured falls back to auto instead of refusing, so
 * pinning Shazam and later removing its key does not switch the feature off.
 */
export async function recognitionProvider(): Promise<RecognitionProvider | null> {
  const available = await availableProviders();
  if (available.length === 0) return null;
  const pref = await recognitionPreference();
  if (pref !== "auto" && available.includes(pref)) return pref;
  return available[0];
}

/** True when at least one recognition provider can be used. */
export async function recognitionConfigured(): Promise<boolean> {
  return (await availableProviders()).length > 0;
}

/** Display name for a provider, so the UI never shows a raw id. */
export function providerLabel(provider: RecognitionProvider | null | undefined): string {
  if (provider === "soundhound") return "SoundHound";
  if (provider === "audd") return "AudD";
  return "Shazam";
}

/** Sanity check for a RapidAPI key entered in the admin UI. */
export function validShazamKey(value: string): boolean {
  const s = value.trim();
  return s.length >= 8 && s.length <= 128 && /^[\x21-\x7e]+$/.test(s);
}

/** Sanity check for an AudD token entered in the admin UI. */
export function validAuddToken(value: string): boolean {
  const s = value.trim();
  return s.length >= 8 && s.length <= 128 && /^[\x21-\x7e]+$/.test(s);
}

/** Sanity check for a SoundHound key entered in the admin UI. */
export function validSoundhoundKey(value: string): boolean {
  const s = value.trim();
  return s.length >= 8 && s.length <= 128 && /^[\x21-\x7e]+$/.test(s);
}

/**
 * The SoundHound endpoint must be an absolute http(s) URL. An empty value is
 * allowed — that is how a saved URL is cleared. */
export function validSoundhoundUrl(value: string): boolean {
  const s = value.trim();
  if (s === "") return true;
  try {
    const url = new URL(s);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Sampling the station's own stream
// ---------------------------------------------------------------------------

/**
 * Remove inline ICY metadata blocks from a captured stream: `metaint` bytes of
 * audio, one length byte, then that many × 16 bytes of metadata (usually an
 * empty block), repeating.
 *
 * A partial trailing block is dropped rather than guessed at — a truncated
 * metadata block fed to a fingerprinting service is noise, and the audio before
 * it is already plenty. Pure, so the checks in scripts/verify-shazam.ts can
 * drive it with crafted bytes.
 */
export function demuxIcy(raw: Uint8Array, metaint: number): Buffer {
  if (!Number.isFinite(metaint) || metaint <= 0) return Buffer.from(raw);
  const out: Buffer[] = [];
  let pos = 0;
  while (pos < raw.length) {
    // Audio block: `metaint` bytes, or whatever is left — metadata only ever
    // follows a *complete* block, so a short remainder is still audio.
    const end = Math.min(pos + metaint, raw.length);
    out.push(Buffer.from(raw.subarray(pos, end)));
    pos = end;
    if (pos >= raw.length) break;
    const len = raw[pos] * 16;
    pos += 1;
    if (len <= 0) continue;
    if (pos + len > raw.length) break; // incomplete metadata block — stop
    pos += len;
  }
  return Buffer.concat(out);
}

/** The station's own stream on loopback, exactly what `getNowPlaying` polls. */
export function stationStreamUrl(st: Pick<StationRow, "engine" | "port" | "mount">): string {
  // Icecast 2, Icecast KH and RSAS publish at the station's own mount; the DNAS
  // generations serve their audio at the root of the port.
  const mount = isIcecast(st.engine) ? st.mount || "/" : "/";
  return `http://127.0.0.1:${st.port}${mount.startsWith("/") ? mount : `/${mount}`}`;
}

export type CapturedSample = {
  audio: Buffer;
  /** True when the engine interleaved metadata we had to strip out. */
  hadMetadata: boolean;
  /** True when we stopped at the byte cap rather than the clock. */
  hitByteCap: boolean;
};

/**
 * Read a few seconds of audio from a stream, in the same way `icyTitle` does —
 * `Icy-MetaData: 1`, then strip the metadata blocks the server interleaves.
 *
 * Bounded on purpose: the read stops at `seconds`, at `maxBytes`, or when the
 * underlying request times out, whichever comes first, and the body reader is
 * always cancelled so a 128 kbps Icecast mount is not left draining into this
 * process.
 */
export async function captureStreamSample(
  url: string,
  opts: {
    seconds?: number;
    maxBytes?: number;
    fetchImpl?: typeof fetch;
  } = {}
): Promise<CapturedSample> {
  const seconds = opts.seconds ?? SAMPLE_SECONDS;
  const maxBytes = opts.maxBytes ?? SAMPLE_MAX_BYTES;
  const doFetch = opts.fetchImpl ?? fetch;

  const chunks: Uint8Array[] = [];
  let total = 0;
  let hadMetadata = false;
  let hitByteCap = false;

  let res: Response;
  try {
    res = await doFetch(url, {
      headers: { "Icy-MetaData": "1" },
      cache: "no-store",
      redirect: "follow",
      signal: AbortSignal.timeout(seconds * 1000 + 5000),
    });
  } catch (err) {
    throw new ShazamError(`Could not reach the station's stream (${(err as Error).message || "network error"}).`);
  }
  if (!res.ok || !res.body) {
    throw new ShazamError(`The station's stream answered HTTP ${res.status}.`);
  }

  const metaint = Number(res.headers.get("icy-metaint") || 0);
  hadMetadata = Number.isFinite(metaint) && metaint > 0;
  const deadline = Date.now() + seconds * 1000;
  const reader = res.body.getReader();
  try {
    while (Date.now() < deadline) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      chunks.push(value);
      total += value.length;
      if (total >= maxBytes) {
        hitByteCap = true;
        break;
      }
    }
  } catch {
    // Timeout or a dropped connection: keep whatever arrived before it.
  } finally {
    void reader.cancel().catch(() => {});
  }

  const raw = concat(chunks, total);
  let audio = hadMetadata ? demuxIcy(raw, metaint) : Buffer.from(raw);
  // The cap is on the *audio*, so a burst that arrived as one big chunk (a
  // finite response, or a fast start) cannot slip past it either.
  if (audio.length > maxBytes) {
    audio = audio.subarray(0, maxBytes);
    hitByteCap = true;
  }
  return { audio, hadMetadata, hitByteCap };
}

function concat(chunks: Uint8Array[], total: number): Uint8Array {
  const buf = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    buf.set(c, off);
    off += c.length;
  }
  return buf;
}

// ---------------------------------------------------------------------------
// Response normalisation
// ---------------------------------------------------------------------------

function str(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t === "" ? null : t;
}

function firstStr(...vs: unknown[]): string | null {
  for (const v of vs) {
    const s = str(v);
    if (s) return s;
  }
  return null;
}

/** `sections[].metadata` is a list of `{ title, text }` — pull one by title. */
function shazamMeta(match: Record<string, unknown>, field: string): string | null {
  const sections = Array.isArray(match.sections) ? match.sections : [];
  for (const section of sections) {
    const s = section as Record<string, unknown>;
    if (str(s.type) !== "SONG") continue;
    const meta = Array.isArray(s.metadata) ? s.metadata : [];
    for (const entry of meta) {
      const m = entry as Record<string, unknown>;
      if ((str(m.title) || "").toLowerCase() === field.toLowerCase()) {
        const text = str(m.text);
        if (text) return text;
      }
    }
  }
  return null;
}

/** `hub.providers[]` carries the Apple Music / Spotify links Shazam resolved. */
function shazamProviderUrl(match: Record<string, unknown>, provider: "apple" | "spotify"): string | null {
  const hub = match.hub as Record<string, unknown> | undefined;
  const providers = Array.isArray(hub?.providers) ? (hub?.providers as unknown[]) : [];
  for (const entry of providers) {
    const p = entry as Record<string, unknown>;
    const type = (str(p.type) || "").toLowerCase();
    const apple = type.includes("apple");
    if (provider === "apple" ? !apple : type === "" || apple) continue;
    const actions = Array.isArray(p.actions) ? p.actions : [];
    for (const a of actions) {
      const uri = str((a as Record<string, unknown>).uri);
      if (uri) return uri;
    }
  }
  return null;
}

/**
 * A Shazam "songs detect" response → one result, or null when nothing matched
 * (an empty `matches` list).
 */
export function normalizeShazam(data: unknown, now = Date.now()): RecognitionResult | null {
  const root = (data ?? {}) as Record<string, unknown>;
  const matches = Array.isArray(root.matches) ? root.matches : [];
  const match = matches[0] as Record<string, unknown> | undefined;
  if (!match) return null;
  const title = firstStr(match.title, shazamMeta(match, "Title"));
  if (!title) return null;

  const images = (match.images ?? {}) as Record<string, unknown>;
  const share = (match.share ?? {}) as Record<string, unknown>;
  const hub = (match.hub ?? {}) as Record<string, unknown>;
  const hubActions = Array.isArray(hub.actions) ? hub.actions : [];
  const hubUri = hubActions
    .map((a) => str((a as Record<string, unknown>).uri))
    .find((u) => u !== null && u !== undefined) ?? null;
  const genres = (match.genres ?? {}) as Record<string, unknown>;

  return {
    provider: "shazam",
    artist: firstStr(match.subtitle, match.artist),
    title,
    album: shazamMeta(match, "Album"),
    genre: firstStr(genres.primary, shazamMeta(match, "Genre")),
    releaseDate: shazamMeta(match, "Released"),
    label: shazamMeta(match, "Label"),
    isrc: shazamMeta(match, "ISRC"),
    artwork: firstStr(images.coverarthq, images.coverart, images.background, share.image),
    url: firstStr(match.url, share.href, hubUri),
    appleMusicUrl: shazamProviderUrl(match, "apple"),
    spotifyUrl: shazamProviderUrl(match, "spotify"),
    spotifyId: null,
    recognizedAt: now,
    sampleSeconds: SAMPLE_SECONDS,
  };
}

/** An AudD response → one result, or null when AudD found nothing. */
export function normalizeAudd(data: unknown, now = Date.now()): RecognitionResult | null {
  const root = (data ?? {}) as Record<string, unknown>;
  if (str(root.status) !== "success") return null;
  const result = root.result as Record<string, unknown> | null | undefined;
  if (!result) return null;
  const title = str(result.title);
  if (!title) return null;

  const apple = (result.apple_music ?? {}) as Record<string, unknown>;
  const appleArtwork = (apple.artwork ?? {}) as Record<string, unknown>;
  const spotify = (result.spotify ?? {}) as Record<string, unknown>;
  const spotifyUrls = (spotify.external_urls ?? {}) as Record<string, unknown>;

  return {
    provider: "audd",
    artist: str(result.artist),
    title,
    album: firstStr(result.album, apple.album),
    genre: null,
    releaseDate: str(result.release_date),
    label: str(result.label),
    isrc: null,
    artwork: firstStr(appleArtwork.url),
    url: str(result.song_link),
    appleMusicUrl: str(apple.url),
    spotifyUrl: firstStr(spotifyUrls.spotify),
    spotifyId: str(spotify.id),
    recognizedAt: now,
    sampleSeconds: SAMPLE_SECONDS,
  };
}

/**
 * Read `a.b.0.c` out of a nested JSON value, tolerating every missing step.
 * SoundHound's payload shape is not public, so the reader below probes rather
 * than assumes. */
function at(data: unknown, path: string): unknown {
  let cur: unknown = data;
  for (const step of path.split(".")) {
    if (cur === null || cur === undefined) return undefined;
    if (Array.isArray(cur)) {
      const i = Number(step);
      cur = Number.isInteger(i) ? cur[i] : undefined;
      continue;
    }
    if (typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[step];
  }
  return cur;
}

/** First non-empty string among `paths`, relative to `node`. */
function firstAt(node: unknown, paths: string[]): string | null {
  return firstStr(...paths.map((p) => at(node, p)));
}

/**
 * Where a SoundHound match is likely to sit — its own name, under `result`, or
 * first in a list. Probed in order; the first node with a title wins.
 */
const SOUNDHOUND_ROOTS = [
  "result",
  "result.track",
  "result.song",
  "result.match",
  "result.matches.0",
  "result.tracks.0",
  "track",
  "song",
  "match",
  "matched",
  "matches.0",
  "tracks.0",
  "data",
  "data.result",
];

/**
 * A SoundHound music-ID response → one result, or null when nothing matched.
 *
 * Deliberately tolerant: SoundHound's Music Fingerprint Identification API is
 * licensed per agreement and its exact JSON is not published, so this accepts
 * the field names the SoundHound/Midomi family of payloads has used (`title`,
 * `artist`, `album`, `genre`, `release_date`, `art[]`, `itunes_url`, …) at any
 * of the usual nesting levels, and reports "no match" rather than failing when
 * it does not recognise a shape.
 */
export function normalizeSoundhound(data: unknown, now = Date.now()): RecognitionResult | null {
  const root = (data ?? {}) as Record<string, unknown>;
  const status = (firstStr(root.status, at(root, "result.status")) || "").toLowerCase();
  if (status === "error" || status === "failed") return null;

  for (const base of [...SOUNDHOUND_ROOTS, ""]) {
    const node = base === "" ? root : at(root, base);
    if (!node || typeof node !== "object") continue;
    const title = firstAt(node, ["title", "song.title", "track.title", "name", "track_name", "song_name"]);
    if (!title) continue;
    return {
      provider: "soundhound",
      artist: firstAt(node, [
        "artist",
        "artist.name",
        "subtitle",
        "artist_name",
        "artistName",
        "track.artist",
      ]),
      title,
      album: firstAt(node, ["album", "album.title", "album_name", "albumName"]),
      genre: firstAt(node, ["genre", "genres.primary", "genre.name", "primary_genre"]),
      releaseDate: firstAt(node, ["release_date", "releaseDate", "released", "year"]),
      label: firstAt(node, ["label", "label.name"]),
      isrc: firstAt(node, ["isrc", "isrc_code"]),
      artwork: firstAt(node, [
        "artwork",
        "artwork_url",
        "artworkUrl",
        "cover",
        "cover_art",
        "album_art",
        "image",
        "art.0.url",
        "art.0",
        "images.0.url",
        "images.0",
        "album.artwork",
      ]),
      url: firstAt(node, [
        "url",
        "web_url",
        "song_link",
        "soundhound_url",
        "share.href",
        "soundhound.page",
      ]),
      appleMusicUrl: firstAt(node, [
        "apple_music_url",
        "appleMusicUrl",
        "apple_music.url",
        "itunes_url",
        "apple.url",
      ]),
      spotifyUrl: firstAt(node, ["spotify_url", "spotify.url", "spotify.external_urls.spotify", "spotify.uri"]),
      spotifyId: firstAt(node, ["spotify_id", "spotify.id"]),
      recognizedAt: now,
      sampleSeconds: SAMPLE_SECONDS,
    };
  }
  return null;
}

/** Friendlier text for the provider errors an operator can actually fix. */
export function shazamErrorMessage(status: number, data: unknown): string {
  const message = str(((data ?? {}) as Record<string, unknown>).message);
  if (status === 401 || status === 403) {
    return "Shazam (RapidAPI) refused the key — check the key and that the Shazam API is subscribed on your RapidAPI account.";
  }
  if (status === 429) return "The Shazam (RapidAPI) quota for this key is used up — try again later.";
  if (status === 400 || status === 422) {
    return `Shazam could not read the sampled audio${message ? ` (${message})` : ""}.`;
  }
  return message ? `Shazam error: ${message}` : `Shazam returned HTTP ${status}.`;
}

export function auddErrorMessage(status: number, data: unknown): string {
  const error = ((data ?? {}) as Record<string, unknown>).error as Record<string, unknown> | undefined;
  const message = str(error?.error_message);
  const code = typeof error?.error_code === "number" ? error.error_code : null;
  if (code === 901 || status === 401 || status === 403) {
    return "AudD refused the API token — check it in Admin → Server settings.";
  }
  if (code === 903 || status === 429) return "AudD's rate limit or quota is reached — try again later.";
  if (message) return `AudD error: ${message}`;
  return `AudD returned HTTP ${status}.`;
}

/**
 * SoundHound failures, with the one hint every operator needs first: this API
 * is partner-gated, so a 404 almost always means the URL is not the endpoint
 * their agreement describes.
 */
export function soundhoundErrorMessage(status: number, data: unknown): string {
  const message = firstStr(
    at(data, "message"),
    at(data, "error.message"),
    at(data, "error_description"),
    at(data, "error")
  );
  if (status === 404) {
    return "SoundHound answered 404 — its music-recognition API is partner-gated, so check that the endpoint URL is the one from your SoundHound agreement (SoundHound's old Houndify developer portal is gone).";
  }
  if (status === 401 || status === 403) {
    return "SoundHound refused the credentials — check the API key (and client ID/key, if you use them) in Admin → Server settings.";
  }
  if (status === 429) return "SoundHound's rate limit or quota is reached — try again later.";
  if (status === 400 || status === 422) {
    return `SoundHound could not read the sampled audio${message ? ` (${message})` : ""}.`;
  }
  return message ? `SoundHound error: ${message}` : `SoundHound returned HTTP ${status}.`;
}

// ---------------------------------------------------------------------------
// Providers
// ---------------------------------------------------------------------------

/** Sample used for one request: raw bytes, no multipart where avoidable. */
async function requestShazam(
  sample: Buffer,
  ctx: { key: string; host: string; fetchImpl: typeof fetch; now: number }
): Promise<RecognitionResult | null> {
  const bytes = new Uint8Array(sample);
  const headers = {
    "Content-Type": "application/octet-stream",
    Accept: "application/json",
    "X-RapidAPI-Key": ctx.key,
    "X-RapidAPI-Host": ctx.host,
  };
  // `/songs/v2/detect` is the current path; the older `/songs/detect` is kept as
  // a fallback so a RapidAPI account that has not picked up v2 still works.
  const paths = [
    `https://${ctx.host}/songs/v2/detect?timezone=UTC&locale=en-US`,
    `https://${ctx.host}/songs/detect?timezone=UTC&locale=en-US`,
  ];
  let lastError: ShazamError | null = null;
  for (const url of paths) {
    let res: Response;
    try {
      res = await ctx.fetchImpl(url, {
        method: "POST",
        headers,
        body: bytes,
        signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
        cache: "no-store",
      });
    } catch (err) {
      throw new ShazamError(`Could not reach Shazam (${(err as Error).message || "network error"}).`);
    }
    let data: unknown = null;
    try {
      data = await res.json();
    } catch {
      /* some failures come back as an empty or non-JSON body */
    }
    if (res.ok) return normalizeShazam(data, ctx.now);
    const error = new ShazamError(shazamErrorMessage(res.status, data));
    // Only a missing route justifies trying the other path — a rejected key or
    // an empty quota would fail the same way twice.
    if (res.status === 404) {
      lastError = error;
      continue;
    }
    throw error;
  }
  throw lastError ?? new ShazamError("Shazam could not be reached.");
}

async function requestAudd(
  sample: Buffer,
  ctx: { token: string; fetchImpl: typeof fetch; now: number }
): Promise<RecognitionResult | null> {
  const form = new FormData();
  form.append("api_token", ctx.token);
  form.append("return", "apple_music,spotify");
  form.append("file", new Blob([new Uint8Array(sample)], { type: "audio/mpeg" }), "sample.mp3");

  let res: Response;
  try {
    res = await ctx.fetchImpl(AUDD_URL, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
      cache: "no-store",
    });
  } catch (err) {
    throw new ShazamError(`Could not reach AudD (${(err as Error).message || "network error"}).`);
  }
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    /* AudD error bodies are JSON, but never assume it */
  }
  if (!res.ok) throw new ShazamError(auddErrorMessage(res.status, data));
  const root = (data ?? {}) as Record<string, unknown>;
  if (str(root.status) !== "success") throw new ShazamError(auddErrorMessage(res.status, data));
  return normalizeAudd(data, ctx.now);
}

/**
 * SoundHound's Music Fingerprint Identification API: raw audio bytes to the
 * endpoint the operator was given. Also sends the Houndify-style client id/key
 * headers when those are set, so both credential styles a SoundHound customer
 * might hold work against the same code path.
 */
async function requestSoundhound(
  sample: Buffer,
  ctx: {
    key: string;
    url: string;
    clientId: string;
    clientKey: string;
    fetchImpl: typeof fetch;
    now: number;
  }
): Promise<RecognitionResult | null> {
  const headers: Record<string, string> = {
    "Content-Type": "application/octet-stream",
    Accept: "application/json",
    Authorization: `Bearer ${ctx.key}`,
    "X-Api-Key": ctx.key,
  };
  if (ctx.clientId && ctx.clientKey) {
    headers["Houndify-Client-ID"] = ctx.clientId;
    headers["Houndify-Client-Key"] = ctx.clientKey;
  }

  let res: Response;
  try {
    res = await ctx.fetchImpl(ctx.url, {
      method: "POST",
      headers,
      body: new Uint8Array(sample),
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
      cache: "no-store",
    });
  } catch (err) {
    throw new ShazamError(`Could not reach SoundHound (${(err as Error).message || "network error"}).`);
  }
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    /* not every gateway answers with JSON */
  }
  if (!res.ok) throw new ShazamError(soundhoundErrorMessage(res.status, data));
  return normalizeSoundhound(data, ctx.now);
}

// ---------------------------------------------------------------------------
// Cache, cooldown, single-flight
// ---------------------------------------------------------------------------

type CacheEntry = { exp: number; outcome: RecognitionOutcome };

const cache = new Map<string, CacheEntry>();
const lastProviderCall = new Map<string, number>();
const inflight = new Map<string, Promise<RecognitionOutcome>>();

/** Test hook: drop every cached/cooldown/in-flight state. */
export function resetRecognitionState(): void {
  cache.clear();
  lastProviderCall.clear();
  inflight.clear();
}

/** Test/UI hook: the cached outcome for a station, without doing any work. */
export function cachedRecognition(stationId: string, now = Date.now()): RecognitionOutcome | null {
  const hit = cache.get(stationId);
  if (!hit || hit.exp <= now) return null;
  const outcome = hit.outcome;
  if (outcome.status === "matched") return { status: "matched", result: outcome.result, cached: true };
  if (outcome.status === "no-match") return { status: "no-match", cached: true };
  return null;
}

function remember(stationId: string, outcome: RecognitionOutcome, now: number): void {
  if (outcome.status !== "matched" && outcome.status !== "no-match") return;
  // Only a handful of stations can be recognized in any minute; a cap keeps a
  // long-lived process from holding on to entries for stations nobody visits.
  if (cache.size > 200) {
    for (const [key, entry] of cache) if (entry.exp <= now) cache.delete(key);
  }
  cache.set(stationId, { exp: now + RECOGNITION_CACHE_MS, outcome: { ...outcome, cached: false } });
}

// ---------------------------------------------------------------------------
// The one entry point
// ---------------------------------------------------------------------------

export type RecognizeOptions = {
  fetchImpl?: typeof fetch;
  /** Injected audio (tests): skips reading the live stream entirely. */
  sample?: Buffer;
  now?: number;
  /** Ignore a cached answer — the UI's explicit "Identify" press. */
  fresh?: boolean;
};

/**
 * Identify what a station is playing.
 *
 * Never throws; every failure is one of the `RecognitionOutcome` statuses so a
 * route (or the admin UI) can render it. `cached` says whether the answer came
 * from the 60-second cache, which is what keeps a popular station's Identify
 * button from costing an API call per listener.
 */
export async function recognizeStation(
  st: StationRow,
  opts: RecognizeOptions = {}
): Promise<RecognitionOutcome> {
  const now = opts.now ?? Date.now();
  const provider = await recognitionProvider();
  if (!provider) return { status: "unconfigured" };

  if (!opts.fresh) {
    const hit = cachedRecognition(st.id, now);
    if (hit) return hit;
    const running = inflight.get(st.id);
    if (running) return running;
  }

  const started = lastProviderCall.get(st.id);
  if (started !== undefined && now - started < RECOGNITION_COOLDOWN_MS) {
    return {
      status: "cooling",
      retryAfterSeconds: Math.max(1, Math.ceil((started + RECOGNITION_COOLDOWN_MS - now) / 1000)),
    };
  }

  if (st.kind === "video") {
    return {
      status: "error",
      error: "This is a video station — song recognition listens to an audio stream.",
    };
  }

  const task = (async (): Promise<RecognitionOutcome> => {
    let sample: Buffer;
    try {
      sample = opts.sample ?? (await captureStreamSample(stationStreamUrl(st), { fetchImpl: opts.fetchImpl })).audio;
    } catch (err) {
      return { status: "error", error: (err as Error).message };
    }
    if (sample.length < MIN_SAMPLE_BYTES) {
      return {
        status: "error",
        error: "The station sent no usable audio — is it on air?",
      };
    }

    // Recording the attempt before the call means a provider outage cannot be
    // turned into a request loop against a paid endpoint.
    lastProviderCall.set(st.id, now);

    let result: RecognitionResult | null;
    try {
      result =
        provider === "soundhound"
          ? await requestSoundhound(sample, {
              key: await soundhoundKey(),
              url: await soundhoundUrl(),
              clientId: soundhoundClientId(),
              clientKey: soundhoundClientKey(),
              fetchImpl: opts.fetchImpl ?? fetch,
              now,
            })
          : provider === "shazam"
            ? await requestShazam(sample, {
                key: await shazamKey(),
                host: shazamHost(),
                fetchImpl: opts.fetchImpl ?? fetch,
                now,
              })
            : await requestAudd(sample, {
                token: await auddToken(),
                fetchImpl: opts.fetchImpl ?? fetch,
                now,
              });
    } catch (err) {
      return { status: "error", error: (err as Error).message };
    }

    const outcome: RecognitionOutcome = result
      ? { status: "matched", result, cached: false }
      : { status: "no-match", cached: false };
    remember(st.id, outcome, now);
    return outcome;
  })().finally(() => inflight.delete(st.id));

  inflight.set(st.id, task);
  return task;
}
