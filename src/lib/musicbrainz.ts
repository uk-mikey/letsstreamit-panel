/**
 * Music metadata for the on-air track — MusicBrainz, the Cover Art Archive and
 * (optionally) AcoustID.
 *
 * Why this exists beside Last.fm and the recognisers: Last.fm gives you an
 * artist, and a recogniser tells you *what* is playing, but neither gives the
 * panel the release facts a radio station actually files and shows — the album,
 * the release year, the label, the catalogue ISRC and a cover. MusicBrainz is
 * the open database behind those facts, and the Cover Art Archive serves the
 * artwork for the same release IDs, so one lookup answers the whole question.
 *
 * None of it needs an account:
 *
 *   - **MusicBrainz** — free, no key. Its policy does require a descriptive
 *     `User-Agent` with contact details (`MUSICBRAINZ_USER_AGENT`, or the value
 *     saved in Admin → Server settings) and **at most one request per second per
 *     client**, so every call in this module goes through one in-process queue
 *     that spaces requests by a second. That queue is the reason this file is a
 *     client and not a bare `fetch` at each call site.
 *   - **Cover Art Archive** — free, no key; `https://coverartarchive.org/release/<mbid>/front-500`.
 *     It answers 404 for a release with no artwork, which the UI handles by
 *     falling back to the Last.fm/recogniser artwork it already has.
 *   - **AcoustID** — free but it needs a lookup key (`ACOUSTID_API_KEY`) *and*
 *     the Chromaprint `fpcalc` binary on the server to produce a fingerprint.
 *     `chromaprintAvailable()` reports that honestly, so a server without
 *     Chromaprint says so instead of failing mysteriously. When both are
 *     present, AcoustID can identify a track with no paid recogniser at all.
 *
 * API responses are cached in-process for 15 minutes, keyed per lookup; nothing
 * here caches the keys themselves (see the note in src/lib/lastfm.ts for why).
 */

import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getSettings } from "./settings";

const MB_BASE = "https://musicbrainz.org/ws/2";
const CAA_BASE = "https://coverartarchive.org";
const ACOUSTID_URL = "https://api.acoustid.org/v2/lookup";

/** MusicBrainz's published limit: one request per second, per client. */
export const MB_MIN_GAP_MS = 1_000;
const CACHE_TTL_MS = 15 * 60_000;
const CACHE_MAX = 300;

export type MbTrack = {
  recordingId: string;
  title: string;
  artist: string;
  artistId: string | null;
  releaseId: string | null;
  releaseTitle: string | null;
  year: string | null;
  label: string | null;
  isrc: string | null;
  durationSecs: number | null;
  /** How well MusicBrainz rated the match, 0-100. */
  score: number;
  genres: string[];
  /** Cover Art Archive front cover, or null when the release has none. */
  artwork: string | null;
  /** The MusicBrainz page for the recording. */
  url: string;
  /** Which service answered — an AcoustID match is confirmed against MusicBrainz. */
  source: "musicbrainz" | "acoustid";
  matchedAt: number;
};

export class MusicBrainzError extends Error {}

// ---------------------------------------------------------------------------
// User agent + key resolution (read per call — see src/lib/lastfm.ts)
// ---------------------------------------------------------------------------

async function storedSetting(key: string): Promise<string> {
  try {
    const stored = await getSettings([key]);
    return (stored[key] || "").trim();
  } catch {
    return "";
  }
}

/**
 * The User-Agent every MusicBrainz and AcoustID request carries.
 *
 * Their policy wants the application name, version and a contact; the default
 * names this app and its version, and an operator can add their own contact
 * URL/e-mail in Admin → Server settings (recommended — it is what keeps a busy
 * station from being rate-limited or blocked).
 */
export async function musicbrainzUserAgent(): Promise<string> {
  const env = (process.env.MUSICBRAINZ_USER_AGENT || "").trim();
  if (env) return env;
  const saved = await storedSetting("musicbrainz_user_agent");
  if (saved) return saved;
  return "LetsStreamIt/1.0 (https://onair.letsstreamit.com)";
}

/** AcoustID lookup key: env wins, then the saved value (optional). */
export async function acoustidKey(): Promise<string> {
  const env = (process.env.ACOUSTID_API_KEY || "").trim();
  if (env) return env;
  return storedSetting("acoustid_api_key");
}

/** Sanity check for a value typed in the admin UI (contact string or API key). */
export function validMusicbrainzValue(value: string, max = 128): boolean {
  const s = value.trim();
  if (s === "") return true;
  return s.length <= max && /^[\x20-\x7e]+$/.test(s);
}

// ---------------------------------------------------------------------------
// One request per second — MusicBrainz's rule, enforced in one place
// ---------------------------------------------------------------------------

let chain: Promise<unknown> = Promise.resolve();
let lastRequestAt = 0;

/** Requests issued so far — the checks in scripts/verify-music.ts read this. */
let requestCount = 0;

export function musicbrainzRequestCount(): number {
  return requestCount;
}

/**
 * Serialise every MusicBrainz/AcoustID call and space them by a second.
 *
 * A chain rather than a token bucket: the failure mode to avoid is a burst of
 * parallel lookups from a page with several cards, and a queue makes the
 * spacing exact and the order deterministic. `sleep`/`now` are injectable so
 * the checks can prove the spacing without waiting.
 */
export function serializeRequests<T>(
  fn: () => Promise<T>,
  opts: { minGapMs?: number; now?: () => number; sleep?: (ms: number) => Promise<void> } = {}
): Promise<T> {
  const minGapMs = opts.minGapMs ?? MB_MIN_GAP_MS;
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  const run = async (): Promise<T> => {
    const wait = lastRequestAt + minGapMs - now();
    if (wait > 0) await sleep(wait);
    lastRequestAt = now();
    requestCount += 1;
    return fn();
  };

  // `chain` is a promise we never let reject, so one failed lookup cannot break
  // the queue for the next caller.
  const next = chain.then(run, run);
  chain = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

/** Test hook: forget the pacing state (used between check sections). */
export function resetMusicbrainzPacing(): void {
  chain = Promise.resolve();
  lastRequestAt = 0;
  requestCount = 0;
}

// ---------------------------------------------------------------------------
// Cache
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
  cache.set(key, { exp: Date.now() + CACHE_TTL_MS, value });
  return value;
}

/** Test hook: drop every cached response. */
export function resetMusicbrainzCache(): void {
  cache.clear();
}

// ---------------------------------------------------------------------------
// MusicBrainz search
// ---------------------------------------------------------------------------

/** Strip the characters a Lucene query treats specially before quoting. */
function lucene(value: string): string {
  return value.replace(/["\\]/g, " ").replace(/\s+/g, " ").trim();
}

function str(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t === "" ? null : t;
}

type MbRecording = Record<string, unknown>;

function secondaryTypes(release: Record<string, unknown>): string[] {
  const group = (release["release-group"] ?? {}) as Record<string, unknown>;
  const list = Array.isArray(group["secondary-types"]) ? (group["secondary-types"] as unknown[]) : [];
  return list.map((t) => String(t).toLowerCase());
}

/**
 * How good a release is to display, lower wins.
 *
 * A radio card wants the release the record actually came out on, so the order
 * is: something with a **date** (that is the year), then an album over a single
 * or an unspecified type, and a **compilation, DJ mix, live or remix** is pushed
 * well back — a search hit often lists a various-artists mix first, and a 2025
 * mix is not the year Roygbiv came out. Ties keep the order MusicBrainz sent,
 * which is its own relevance.
 */
export function releaseQuality(release: Record<string, unknown>): number {
  const group = (release["release-group"] ?? {}) as Record<string, unknown>;
  const type = (str(group["primary-type"]) || "").toLowerCase();
  let score = type === "album" ? 0 : type === "ep" ? 2 : type === "single" ? 4 : 6;
  const secondary = secondaryTypes(release);
  if (secondary.some((t) => ["compilation", "dj-mix", "live", "remix", "mixtape"].includes(t))) score += 10;
  // A bootleg, promotion or pseudo-release is not what the record came out on.
  // MusicBrainz marks these, and its search happily returns a 2001 promotion
  // copy above the real album — which is exactly the sort of thing that makes a
  // station page look wrong.
  const status = (str(release.status) || "").toLowerCase();
  if (status && status !== "official" && status !== "withdrawn") score += 8;
  if (!str(release.date)) score += 20;
  return score;
}

/** Album titles compared loosely: case, accents and punctuation do not matter. */
export function normalizeTitle(value: string | null | undefined): string {
  return (value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Releases sorted by date, earliest first, undated last.
 *
 * For a radio card "the year" means the year the record came out, and an album
 * has a dozen editions — the 2001 original, a 2011 remaster, a 2024 reissue.
 * Picking any of them would be defensible and picking a random one is not, so
 * the tie inside an equal-quality group goes to the original edition.
 */
export function releaseDateRank(release: Record<string, unknown>): number {
  const raw = str(release.date);
  if (!raw) return Number.MAX_SAFE_INTEGER;
  const [y, m, d] = raw.split("-").map((part) => Number(part));
  if (!Number.isFinite(y)) return Number.MAX_SAFE_INTEGER;
  return y * 10_000 + (Number.isFinite(m) ? m : 1) * 100 + (Number.isFinite(d) ? d : 1);
}

/**
 * The one ordering this module uses for releases, lower first: a well-typed,
 * dated, non-compilation release, then the earliest edition, then one that names
 * a label.
 */
export function compareReleases(a: Record<string, unknown>, b: Record<string, unknown>): number {
  return (
    releaseQuality(a) - releaseQuality(b) ||
    releaseDateRank(a) - releaseDateRank(b) ||
    Number(releaseLabel(b) !== null) - Number(releaseLabel(a) !== null)
  );
}

/** The release to show for a recording: the best one it is linked to. */
function bestRelease(rec: MbRecording): Record<string, unknown> | null {
  const releases = Array.isArray(rec.releases) ? (rec.releases as Record<string, unknown>[]) : [];
  if (releases.length === 0) return null;
  return [...releases].sort(compareReleases)[0] ?? null;
}

/**
 * A release's label name, or null.
 *
 * MusicBrainz stores the literal `[no label]` for a release nobody owns, which
 * is a fact about the database rather than a label — showing it as a chip on a
 * station page would be worse than showing nothing, so it is treated as absent.
 */
function releaseLabel(release: Record<string, unknown> | null): string | null {
  if (!release) return null;
  const info = Array.isArray(release["label-info"]) ? release["label-info"] : [];
  for (const entry of info) {
    const label = ((entry as Record<string, unknown>).label ?? {}) as Record<string, unknown>;
    const name = str(label.name);
    if (name && name.toLowerCase() !== "[no label]") return name;
  }
  return null;
}

function genresOf(rec: MbRecording): string[] {
  const out: string[] = [];
  for (const key of ["genres", "tags"]) {
    const list = Array.isArray(rec[key]) ? (rec[key] as unknown[]) : [];
    for (const entry of list) {
      const name = str((entry as Record<string, unknown>).name);
      if (name && !out.includes(name)) out.push(name);
    }
  }
  return out.slice(0, 5);
}

/** Turn one `recording` object from a MusicBrainz response into an MbTrack. */
export function toMbTrack(
  rec: MbRecording,
  source: "musicbrainz" | "acoustid" = "musicbrainz",
  now = Date.now()
): MbTrack | null {
  const id = str(rec.id);
  const title = str(rec.title);
  if (!id || !title) return null;

  const credits = Array.isArray(rec["artist-credit"]) ? (rec["artist-credit"] as unknown[]) : [];
  let artist = "";
  let artistId: string | null = null;
  for (const credit of credits) {
    const c = credit as Record<string, unknown>;
    const a = (c.artist ?? {}) as Record<string, unknown>;
    artist += str(c.name) || str(a.name) || "";
    // Kept verbatim, spaces and all: a joinphrase *is* " & ", and trimming it
    // turns a collaboration into "A&B".
    if (typeof c.joinphrase === "string") artist += c.joinphrase;
    if (!artistId) artistId = str(a.id);
  }

  const release = bestRelease(rec);
  const releaseId = release ? str(release.id) : null;
  const date = release ? str(release.date) : null;
  const length = typeof rec.length === "number" ? rec.length : null;
  const releases = Array.isArray(rec.releases) ? rec.releases : [];
  // A search hit often carries one release; an AcoustID recording may carry many.
  const withLabel = releases
    .map((r) => ({ release: r as Record<string, unknown>, label: releaseLabel(r as Record<string, unknown>) }))
    .find((r) => r.label);
  const isrcs = Array.isArray(rec.isrcs) ? (rec.isrcs as unknown[]) : [];

  return {
    recordingId: id,
    title,
    artist: artist.trim(),
    artistId,
    releaseId,
    releaseTitle: release ? str(release.title) : null,
    year: date ? (date.length === 4 ? date : date.slice(0, 4)) : null,
    label: releaseLabel(release) ?? withLabel?.label ?? null,
    isrc: str(isrcs[0]),
    durationSecs: length === null ? null : Math.round(length / 1000),
    score: typeof rec.score === "number" ? rec.score : source === "acoustid" ? 100 : 0,
    genres: genresOf(rec),
    artwork: releaseId ? coverArtUrl(releaseId, 500) : null,
    url: `https://musicbrainz.org/recording/${id}`,
    source,
    matchedAt: now,
  };
}

/**
 * The Cover Art Archive front cover for a release. 404s when the release has no
 * artwork — callers fall back to whatever artwork they already have.
 */
export function coverArtUrl(releaseId: string, size: 250 | 500 | 1200 = 500): string {
  return `${CAA_BASE}/release/${encodeURIComponent(releaseId)}/front-${size}`;
}

/**
 * The label of a release.
 *
 * This is a second request on purpose: the search endpoint reports
 * `label-info` as **null for every release** (verified against the live API),
 * so the label a station files can only come from the release lookup endpoint,
 * which does carry it. Cached with everything else, and paced by the same
 * one-per-second queue.
 */
export async function releaseLabelInfo(
  releaseId: string,
  opts: { fetchImpl?: typeof fetch } = {}
): Promise<string | null> {
  const id = releaseId.trim();
  if (!id) return null;
  return cached(`mbrel:${id}`, async () => {
    const url = `${MB_BASE}/release/${encodeURIComponent(id)}?fmt=json&inc=labels`;
    const data = (await mbJson(url, opts.fetchImpl)) as Record<string, unknown>;
    return releaseLabel(data);
  });
}

/**
 * Look a track up on MusicBrainz by artist and title.
 *
 * Returns the highest-scoring recording, preferring one that carries a release
 * (and therefore a cover and a year). Null when nothing matches.
 */
export async function searchRecording(
  artist: string,
  title: string,
  opts: { album?: string | null; fetchImpl?: typeof fetch; now?: number } = {}
): Promise<MbTrack | null> {
  const a = lucene(artist);
  const t = lucene(title);
  if (!t) return null;
  return cached(`mb:${a.toLowerCase()}:${t.toLowerCase()}:${(opts.album || "").toLowerCase()}`, async () => {
    const parts = [`recording:"${t}"`];
    if (a) parts.push(`artist:"${a}"`);
    if (opts.album) parts.push(`release:"${lucene(opts.album)}"`);
    const url =
      `${MB_BASE}/recording?query=${encodeURIComponent(parts.join(" AND "))}` +
      `&fmt=json&limit=8&inc=isrcs+releases+artist-credits+genres`;
    const data = await mbJson(url, opts.fetchImpl);
    const list = Array.isArray((data as Record<string, unknown>).recordings)
      ? ((data as Record<string, unknown>).recordings as unknown[])
      : [];
    const wantedAlbum = normalizeTitle(opts.album);
    const candidates = list
      .map((r) => {
        const rec = r as MbRecording;
        const release = bestRelease(rec);
        return {
          track: toMbTrack(rec, "musicbrainz", opts.now),
          release,
          // The caller named an album: a release with exactly that title is the
          // one they mean. `release:"..."` on its own matches loosely enough to
          // return "Discovery: Bonus Tracks From daftclub.com".
          albumMatch: wantedAlbum !== "" && normalizeTitle(str(release?.title)) === wantedAlbum,
        };
      })
      .filter((c): c is { track: MbTrack; release: Record<string, unknown> | null; albumMatch: boolean } => c.track !== null)
      /**
       * Pick the best-documented candidate, not merely the highest-scoring one:
       * the release is what carries the cover art, the year and the label, and a
       * compilation, DJ mix or bootleg is worth avoiding. A weak match (<80) has
       * to be clearly better than the alternatives before it wins, so a bad
       * guess cannot be promoted just because it happens to be dated.
       */
      .sort((a, b) => {
        if (a.albumMatch !== b.albumMatch) return a.albumMatch ? -1 : 1;
        const penalty = (a.track.score < 80 ? 25 : 0) - (b.track.score < 80 ? 25 : 0);
        if (penalty !== 0) return penalty;
        if (a.release && b.release) return compareReleases(a.release, b.release);
        if (a.release) return -1;
        if (b.release) return 1;
        return b.track.score - a.track.score;
      });
    const chosen = candidates[0]?.track ?? null;
    if (!chosen?.releaseId || chosen.label) return chosen;
    // Best effort: a label is a nice-to-have on the card, and a MusicBrainz
    // hiccup on this one request must not turn a good match into an error.
    try {
      const label = await releaseLabelInfo(chosen.releaseId, { fetchImpl: opts.fetchImpl });
      return label ? { ...chosen, label } : chosen;
    } catch {
      return chosen;
    }
  });
}

async function mbJson(url: string, fetchImpl?: typeof fetch): Promise<unknown> {
  const ua = await musicbrainzUserAgent();
  const doFetch = fetchImpl ?? fetch;
  return serializeRequests(async () => {
    let res: Response;
    try {
      res = await doFetch(url, {
        headers: { Accept: "application/json", "User-Agent": ua },
        cache: "no-store",
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      throw new MusicBrainzError(`Could not reach MusicBrainz (${(err as Error).message || "network error"}).`);
    }
    if (res.status === 503) {
      throw new MusicBrainzError("MusicBrainz is rate-limiting this server — try again in a moment.");
    }
    if (!res.ok) throw new MusicBrainzError(`MusicBrainz returned HTTP ${res.status}.`);
    try {
      return await res.json();
    } catch {
      throw new MusicBrainzError("MusicBrainz returned a response that was not JSON.");
    }
  });
}

// ---------------------------------------------------------------------------
// AcoustID (free fingerprint lookup — needs Chromaprint on the server)
// ---------------------------------------------------------------------------

let chromaprint: boolean | null = null;

/**
 * Is the Chromaprint `fpcalc` binary available?
 *
 * Cached per process, because the answer only changes when someone installs the
 * package. Serverless/hosting images rarely have it — `SOUNDHOUND…`-style paid
 * recognisers or the RapidAPI Shazam route exist for exactly this reason.
 */
export function chromaprintAvailable(): boolean {
  if (chromaprint !== null) return chromaprint;
  try {
    execFileSync("fpcalc", ["-version"], { timeout: 4_000, stdio: "ignore" });
    chromaprint = true;
  } catch {
    chromaprint = false;
  }
  return chromaprint;
}

/** Test hook. */
export function resetChromaprintProbe(): void {
  chromaprint = null;
}

export type Fingerprint = { fingerprint: string; durationSecs: number };

/** Fingerprint an audio file with `fpcalc` (Chromaprint). */
export function fingerprintFile(filePath: string): Promise<Fingerprint> {
  return new Promise((resolve, reject) => {
    if (!chromaprintAvailable()) {
      reject(new MusicBrainzError("Chromaprint (fpcalc) is not installed on this server."));
      return;
    }
    execFile("fpcalc", ["-json", filePath], { timeout: 30_000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      if (err) {
        reject(new MusicBrainzError(`Could not fingerprint the audio (${err.message}).`));
        return;
      }
      try {
        const data = JSON.parse(stdout) as { duration?: number; fingerprint?: string };
        const fingerprint = str(data.fingerprint);
        if (!fingerprint) throw new Error("no fingerprint in fpcalc output");
        resolve({ fingerprint, durationSecs: Math.round(data.duration ?? 0) });
      } catch (e) {
        reject(new MusicBrainzError(`Could not read the fingerprint (${(e as Error).message}).`));
      }
    });
  });
}

/**
 * Guess an extension for a raw stream sample from its own bytes, so `fpcalc`'
 * demuxer has a hint.
 *
 * The sample comes off whatever the station is broadcasting, and the extension
 * is the only thing telling the decoder what container it is looking at — an
 * AAC stream named `.mp3` is decoded as garbage. The first few bytes are enough
 * for every format the engines serve.
 */
export function sniffAudioExtension(audio: Buffer): string {
  const b = audio.subarray(0, 12);
  if (b.subarray(0, 4).toString("latin1") === "OggS") return "ogg";
  if (b.subarray(0, 4).toString("latin1") === "fLaC") return "flac";
  if (b.subarray(0, 3).toString("latin1") === "ID3") return "mp3";
  if (b[0] === 0xff && (b[1] & 0xf6) === 0xf0) return "aac"; // ADTS
  if (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) return "mp3";
  if (b.subarray(0, 4).toString("latin1") === "RIFF") return "wav";
  return "mp3";
}

/**
 * Fingerprint an in-memory audio buffer.
 *
 * `fpcalc` reads files, not streams, so a captured stream sample has to touch
 * the disk — a private temp directory (0600, always removed, including on
 * failure) rather than a shared path, because a station's audio is not a public
 * artefact and two lookups must not race for the same filename.
 */
export function fingerprintBuffer(audio: Buffer, extHint?: string): Promise<Fingerprint> {
  if (!chromaprintAvailable()) {
    return Promise.reject(new MusicBrainzError("Chromaprint (fpcalc) is not installed on this server."));
  }
  let dir: string;
  try {
    dir = mkdtempSync(join(tmpdir(), "lss-fp-"));
  } catch {
    return Promise.reject(new MusicBrainzError("Could not create a temporary file for the fingerprint."));
  }
  const file = join(dir, `sample.${(extHint || sniffAudioExtension(audio)).replace(/[^a-z0-9]/gi, "") || "mp3"}`);
  try {
    writeFileSync(file, audio, { mode: 0o600 });
  } catch {
    rmSync(dir, { recursive: true, force: true });
    return Promise.reject(new MusicBrainzError("Could not write the sample for fingerprinting."));
  }
  return fingerprintFile(file).finally(() => rmSync(dir, { recursive: true, force: true }));
}

/**
 * Resolve a fingerprint through AcoustID, then the recording through
 * MusicBrainz for the release facts (AcoustID's own recording payload is thin).
 */
export async function acoustidLookup(
  fp: Fingerprint,
  opts: { fetchImpl?: typeof fetch; now?: number } = {}
): Promise<MbTrack | null> {
  const key = await acoustidKey();
  if (!key) return null;
  const ua = await musicbrainzUserAgent();
  const url =
    `${ACOUSTID_URL}?client=${encodeURIComponent(key)}&meta=recordings+releases+artist-credits+tracks+isrcs` +
    `&duration=${encodeURIComponent(String(fp.durationSecs))}` +
    `&fingerprint=${encodeURIComponent(fp.fingerprint)}`;
  const doFetch = opts.fetchImpl ?? fetch;
  const data = await serializeRequests(async () => {
    let res: Response;
    try {
      res = await doFetch(url, {
        headers: { Accept: "application/json", "User-Agent": ua },
        cache: "no-store",
        signal: AbortSignal.timeout(20_000),
      });
    } catch (err) {
      throw new MusicBrainzError(`Could not reach AcoustID (${(err as Error).message || "network error"}).`);
    }
    if (!res.ok) throw new MusicBrainzError(`AcoustID returned HTTP ${res.status}.`);
    try {
      return (await res.json()) as Record<string, unknown>;
    } catch {
      throw new MusicBrainzError("AcoustID returned a response that was not JSON.");
    }
  });

  const status = str(data.status);
  const error = (data.error ?? {}) as Record<string, unknown>;
  if (status && status !== "ok") {
    const message = str(error.message);
    if (error.code === 4 || /api key/i.test(message || "")) {
      throw new MusicBrainzError("AcoustID rejected the API key — check it in Admin → Server settings.");
    }
    throw new MusicBrainzError(message ? `AcoustID error: ${message}` : `AcoustID returned status "${status}".`);
  }

  const results = Array.isArray(data.results) ? (data.results as unknown[]) : [];
  return bestAcoustidResult(results, opts.now);
}

/** Pull the best recording out of an AcoustID `results` array. */
export function bestAcoustidResult(results: unknown[], now = Date.now()): MbTrack | null {
  const best = results
    .map((r) => r as Record<string, unknown>)
    .sort((a, b) => Number(b.score ?? 0) - Number(a.score ?? 0))[0];
  if (!best) return null;
  const recordings = Array.isArray(best.recordings) ? (best.recordings as unknown[]) : [];
  for (const recording of recordings) {
    const track = toMbTrack(recording as MbRecording, "acoustid", now);
    if (track) return track;
  }
  return null;
}

/** True when AcoustID can actually be used on this server. */
export async function acoustidConfigured(): Promise<boolean> {
  return (await acoustidKey()) !== "" && chromaprintAvailable();
}

/** The free metadata services are always available (no accounts involved). */
export function musicbrainzAvailable(): boolean {
  return true;
}

/**
 * One fingerprint attempt per station per minute: an AcoustID attempt pulls
 * ~12s of audio out of the station's own engine and decodes it, so a page
 * refresh must not be able to repeat it. Pure, so the checks in
 * scripts/verify-music.ts can drive the clock instead of waiting.
 */
export const ACOUSTID_COOLDOWN_MS = 60_000;

export function acoustidAllowed(now: number, lastAttemptMs: number): boolean {
  return now - lastAttemptMs >= ACOUSTID_COOLDOWN_MS;
}
