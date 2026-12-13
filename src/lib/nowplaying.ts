import fs from "node:fs";
import path from "node:path";
import type { StationRow } from "./types";
import { AUDIO_EXTENSION_SET, extensionOf } from "./media-guard";
import { isIcecast, mediaDir, nowPlayingStateFile } from "./streams";
import { isHlsEngine } from "./engines";

export type NowPlaying = {
  /**
   * Current track title — from the engine, from the stream's ICY block, or from
   * the played file (see `source`); null when nothing could answer.
   */
  title: string | null;
  /** Artist from the played file's own tags; null when the title came from the engine. */
  artist: string | null;
  /** Album from the played file's own tags, when it carries one. */
  album: string | null;
  /** Duration of the played file, used to tell a remix from the studio cut. */
  durationSecs: number | null;
  /** Live listener count (null when the engine cannot be reached). */
  listeners: number | null;
  /** True when the engine answered this poll. */
  online: boolean;
  /**
   * Whether a source is actually publishing to this station's mount, as the
   * engine's own stats report it.
   *
   * `online: true` only means the engine answered the poll. A station whose
   * engine is up with nothing connected — no AutoDJ, no DJ — is silent, and a
   * silent stream reports no track either: without this flag the two are
   * indistinguishable, and a player ends up claiming to be on air while
   * nothing is being broadcast. `null` means the engine could not be asked.
   */
  sourceConnected: boolean | null;
  /**
   * Where `title` came from: the engine's stats endpoint, the stream's inline
   * ICY block, the AutoDJ's own file, or nowhere (`null`).
   */
  source: "engine" | "icy" | "file" | null;
};

const OFFLINE: NowPlaying = {
  title: null,
  artist: null,
  album: null,
  durationSecs: null,
  listeners: null,
  online: false,
  sourceConnected: null,
  source: null,
};

/** What a stats endpoint told us, before any stream-level fallback. */
type Stats = {
  title: string | null;
  listeners: number | null;
  /** True when the engine answered this poll. */
  online: boolean;
  /**
   * Whether the engine lists a source on this station's own mount — `null` when
   * the engine could not be asked at all.
   */
  sourceConnected: boolean | null;
};

/**
 * Titles a source writes when it has nothing to say. The panel's own README
 * names this scenario — a DJ whose encoder is never configured, a relay that
 * strips metadata, a source that streams the literal word "Streaming" — and
 * treating them as *no title* is what lets the file the AutoDJ is playing
 * answer instead of the panel showing "Streaming" as if it were a track.
 */
const PLACEHOLDER_TITLES = new Set([
  "streaming",
  "unknown",
  "unknown artist",
  "unknown title",
  "unknown - unknown",
  "no title",
  "untitled",
  "n/a",
  "none",
]);

/**
 * Normalise a raw title from a stats endpoint or ICY block: empty, the
 * conventional "-" (used by sources to clear metadata) and the placeholders
 * above become null, and our own station name is stripped when the engine
 * prepends it, so the UI shows just the track.
 */
function cleanTitle(raw: string | null | undefined, st: StationRow): string | null {
  const t = (raw || "").trim();
  if (!t || t === "-") return null;
  const stripped =
    st.name && t.startsWith(`${st.name} - `) ? t.slice(st.name.length + 3).trim() : t;
  if (!stripped || PLACEHOLDER_TITLES.has(stripped.toLowerCase())) return null;
  return stripped;
}

/**
 * Read the inline ICY `StreamTitle` straight from the streaming server — the
 * same metadata listeners see in VLC/Winamp. Used when the engine's stats
 * endpoint reports no title (some sources only push inline metadata).
 *
 * Sends `Icy-MetaData: 1`; the server then interleaves a metadata block every
 * `icy-metaint` bytes of audio. Reads are bounded: we stop at the first
 * metadata block (or earlier when it is empty).
 */
export async function icyTitle(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, {
      headers: { "Icy-MetaData": "1" },
      signal: AbortSignal.timeout(8000),
      cache: "no-store",
    });
    const metaint = Number(res.headers.get("icy-metaint") || 0);
    // Reject absent or unreasonable intervals before allocating/reading audio.
    if (!res.ok || !res.body || !Number.isInteger(metaint) || metaint <= 0 || metaint > 1024 * 1024) {
      await res.body?.cancel();
      return null;
    }

    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let got = 0;
    // Audio block, the length byte and one maximally-sized metadata block.
    const want = metaint + 1 + 255 * 16;
    try {
      while (got < want) {
        const { done, value } = await reader.read();
        if (done || !value) break;
        chunks.push(value);
        got += value.length;
        if (got >= metaint + 1) {
          const buf = concat(chunks, got);
          const len = buf[metaint] * 16;
          if (len <= 0) return null; // first block is empty — no metadata yet
          if (got >= metaint + 1 + len) {
            const meta = new TextDecoder()
              .decode(buf.subarray(metaint + 1, metaint + 1 + len))
              .replace(/\0+$/, "");
            // Apostrophes inside a title are literal (e.g. Guns N' Roses).
            // The field ends at the closing quote followed by a semicolon.
            const m = /StreamTitle\s*=\s*(?:'([\s\S]*?)'\s*;|"([\s\S]*?)"\s*;)/i.exec(meta);
            return m ? m[1] || m[2] || null : null;
          }
        }
      }
    } finally {
      void reader.cancel().catch(() => {});
    }
    return null;
  } catch {
    return null;
  }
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

/**
 * Icecast: /status-json.xsl. The current song is in `source.title`; when
 * several mounts are listed, prefer the one on this station's mount.
 */
async function icecastStats(st: StationRow): Promise<Stats> {
  const res = await fetch(`http://127.0.0.1:${st.port}/status-json.xsl`, {
    signal: AbortSignal.timeout(4000),
    cache: "no-store",
  });
  if (!res.ok) return OFFLINE;
  const data = (await res.json()) as {
    icestats?: {
      source?:
        | { listenurl?: string; title?: string; artist?: string; listeners?: number }
        | Array<{ listenurl?: string; title?: string; artist?: string; listeners?: number }>;
    };
  };
  const raw = data.icestats?.source;
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const mount = st.mount || "/";
  const own = list.filter((s) => {
    if (typeof s.listenurl !== "string") return false;
    try {
      return new URL(s.listenurl).pathname === mount;
    } catch {
      return s.listenurl === mount;
    }
  });
  // Never borrow a song/listener count from an unrelated mount. Older servers
  // without listenurl are usable only when their single source is unambiguous.
  const pick = own.length ? own : list.length === 1 && !list[0].listenurl ? list : [];
  let title: string | null = null;
  let listeners = 0;
  for (const s of pick) {
    listeners += typeof s.listeners === "number" ? s.listeners : 0;
    const t = cleanTitle(s.title, st);
    const artist = cleanTitle(s.artist, st);
    if (t && !title) title = artist && !t.startsWith(`${artist} - `) ? `${artist} - ${t}` : t;
  }
  // Icecast lists a `source` only while something is connected to that mount, so
  // an empty pick list is a silent station, not a missing title.
  return {
    title,
    // Icecast counts the HLS packager as one listener, but it cannot see the
    // HLS viewers behind the panel's segment proxy. Reporting that 1 would be a
    // permanent lie; null means "the engine cannot answer this for HLS", and the
    // player/UI fall back to "on air" without inventing an audience number.
    listeners: isHlsEngine(st.engine) ? null : listeners,
    online: true,
    sourceConnected: pick.length > 0,
  };
}

/**
 * Shoutcast DNAS: /stats?json=1 answers without credentials on current
 * versions but some want a password — try both. The current song is
 * `songtitle`; `streamtitle` is the station description, NOT the song.
 */
async function shoutcastStats(st: StationRow): Promise<Stats> {
  const base = `http://127.0.0.1:${st.port}/stats?json=1`;
  // The generated AutoDJ uses stream 1. DNAS v2 can require an explicit SID;
  // keep the no-SID form for older DNAS installations.
  const urls = [`${base}&sid=1`, base, `${base}&sid=1&pass=${encodeURIComponent(st.sourcePassword)}`];
  let answered = false;
  for (const url of urls) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(4000), cache: "no-store" });
      if (!res.ok) continue;
      type ShoutcastStream = { songtitle?: string; currentlisteners?: number; streamid?: number };
      const data = (await res.json()) as ShoutcastStream & { streams?: ShoutcastStream[] };
      answered = true;
      const stream = Array.isArray(data.streams)
        ? data.streams.find((s) => Number(s.streamid) === 1)
        : data;
      if (!stream || typeof stream !== "object") continue;
      return {
        title: cleanTitle(stream.songtitle, st),
        listeners: typeof stream.currentlisteners === "number" ? stream.currentlisteners : null,
        online: true,
        sourceConnected: true,
      };
    } catch {
      /* try the next form */
    }
  }
  // DNAS answers with no streams at all when nothing is connected to it — the
  // running-server-but-silent case, which the engine still proves is alive.
  if (answered) return { title: null, listeners: null, online: true, sourceConnected: false };
  return OFFLINE;
}

/**
 * Shoutcast DNAS **1.9.8** (2007) stats: it has no JSON stats file. Its
 * `/7.html` answers unauthenticated on the listener port, speaks HTTP/0.9 —
 * the bare status line lands in Node's response *body* — and formats the
 * answer as `current,peak,max,reported,bitrate-flag,song`, the song carrying
 * commas of its own. `/stats?json=1` does not exist on this generation.
 */
async function fetchSeven(port: number): Promise<string | "401"> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/7.html`, {
      signal: AbortSignal.timeout(4000),
      cache: "no-store",
    });
    if (res.status === 401) return "401";
    if (!res.ok) return "";
    return (await res.text()).replace(/<[^>]*>/g, "").trim();
  } catch {
    return "";
  }
}

/**
 * Turn the /7.html line into v1's current song and listener count. The song
 * is the part after the *fifth* comma, joined — titles contain commas. An
 * empty song is not a title (a source with none configured); the ICY/file
 * fallback chain applies exactly as it does for DNAS v2.
 */
async function shoutcast1Stats(st: StationRow): Promise<Stats> {
  const line = await fetchSeven(st.port);
  if (line === "") return OFFLINE;
  if (line === "401") return { title: null, listeners: null, online: true, sourceConnected: null };
  const parts = line.split(",");
  if (parts.length < 6) return OFFLINE;
  const listeners = Number(parts[0]);
  // The song is the part after the fifth comma — titles can contain commas, so
  // the joined remainder is the track, exactly as the file reports it to v1:
  // "Artist - Track ( Album )".
  const song = parts.slice(5).join(",");
  return {
    title: cleanTitle(song, st),
    listeners: Number.isFinite(listeners) ? listeners : null,
    online: true,
    sourceConnected: listeners > 0 ? true : null,
  };
}

/* ---------------------------------------------------------------------------
 * The played file's own tags
 *
 * Engines only ever carry one string of metadata ("Artist - Title"), and some
 * streams carry none at all: a relay that strips `StreamTitle`, a DJ whose
 * encoder was never configured, an engine whose stats page refuses to answer.
 * The AutoDJ, on the other hand, *knows* which file it queued — Liquidsoap
 * writes it to `nowplaying.txt` (see `liquidsoapScript`) — and the file knows
 * its own tags. So the last resort is not another guess at the stream: it is
 * reading the MP3 that is on air, which also carries the album and the real
 * duration that the single ICY string cannot.
 * ------------------------------------------------------------------------ */

export type FileTags = {
  /** Tag title, or the file's own name when it carries none. */
  title: string;
  artist: string | null;
  album: string | null;
  durationSecs: number | null;
};

/**
 * The file path Liquidsoap last reported, or null when there is nothing usable
 * in the state file. The path is written by another process, so it is accepted
 * only when it names an audio file *inside this station's own media directory*
 * — a stale entry, a live DJ (no file at all) or a hand-edited file can then
 * never make the panel read something else.
 */
export function playingFileFromState(mediaDirectory: string, state: string): string | null {
  const first = (state.split("\n", 1)[0] ?? "").trim();
  if (!first) return null;
  if (!AUDIO_EXTENSION_SET.has(extensionOf(first))) return null;
  const root = path.resolve(mediaDirectory);
  const abs = path.resolve(first);
  if (!abs.startsWith(root + path.sep)) return null;
  return abs;
}

/** "Artist - Title", the shape everything downstream (MusicBrainz, lyrics, hype) parses. */
export function formatTrack(tags: FileTags): string {
  const title = tags.title.trim();
  const artist = (tags.artist || "").trim();
  if (artist && title) return `${artist} - ${title}`;
  return title || artist;
}

/**
 * Read a played file's own tags. Best effort by design: an untagged file is
 * not an error, it just answers with its name — which is still more than the
 * engine had.
 */
/**
 * Files whose tags could not be read at all, so a corrupt file in the library
 * is reported once instead of on every 15-second poll.
 */
const unreadableTags = new Set<string>();

export async function readFileTags(file: string): Promise<FileTags | null> {
  try {
    if (!fs.statSync(file).isFile()) return null;
  } catch {
    return null; // deleted between the write and the read
  }
  const fallbackTitle = path.basename(file, path.extname(file));
  try {
    const mm = await import("music-metadata");
    const meta = await mm.parseFile(file, { duration: true });
    return {
      title: (meta.common.title || "").trim() || fallbackTitle,
      artist: (meta.common.artist || "").trim() || null,
      album: (meta.common.album || "").trim() || null,
      durationSecs: meta.format.duration ? Math.round(meta.format.duration) : null,
    };
  } catch (err) {
    if (!unreadableTags.has(file) && unreadableTags.size < 500) {
      unreadableTags.add(file);
      console.error("[nowplaying] could not read the played file's tags:", (err as Error).message);
    }
    return null;
  }
}

/** The file the AutoDJ is playing right now, with the tags it carries. */
export async function playingFileNow(st: StationRow): Promise<FileTags | null> {
  let state: string;
  try {
    state = fs.readFileSync(nowPlayingStateFile(st.id), "utf8");
  } catch {
    return null; // no AutoDJ run has queued a file yet
  }
  const root = mediaDir(st.id);
  const file = playingFileFromState(root, state);
  if (!file) return null;
  try {
    // A lexical prefix alone accepts symlinks pointing outside this station.
    const realRoot = await fs.promises.realpath(root);
    const realFile = await fs.promises.realpath(/* turbopackIgnore: true */ file);
    if (!realFile.startsWith(realRoot + path.sep)) return null;
    return readFileTags(realFile);
  } catch {
    return null; // removed or replaced since Liquidsoap reported it
  }
}

/* ---------------------------------------------------------------------------
 * The resolver
 * ------------------------------------------------------------------------ */

/**
 * Polls the station's engine for the current song and listener count, in order
 * of how close each source is to what a listener actually hears:
 *
 * 1. Icecast /status-json.xsl (title comes from source metadata) or Shoutcast
 *    /stats?json=1 (songtitle + currentlisteners).
 * 2. The inline ICY `StreamTitle`, read directly from the streaming server, so
 *    track info shows even when the stats endpoint has none.
 * 3. The file the AutoDJ queued, read from disk with its own tags — the
 *    fallback for a stream that carries no metadata at all, and for a stream
 *    whose stats page refuses to answer. Steps 2 and 3 are only reached while
 *    the station is meant to be on air, so a stopped station never shows the
 *    track it happened to play before it stopped.
 */
export async function getNowPlaying(st: StationRow): Promise<NowPlaying> {
  try {
    // A stats endpoint that refuses to answer — or an engine that is not
    // listening at all — is not the end of the chain: the stream and the file
    // on air are asked next. This is the polled path for every page, so the
    // failure is deliberately not logged; the `online` flag reports it.
    let stats: Stats = OFFLINE;
    try {
      stats =
        // A live-video station's engine is its video ingest (MediaMTX, SRS, Red5 Free, Red5 Pro or NGINX RTMP),
        // which serves HLS and no Shoutcast or Icecast statistics document: asking its port would
        // burn a request that can only time out. "Offline" is the honest answer,
        // and the video card reads the ingest's own API for what it needs.
        st.kind === "video"
          ? OFFLINE
          : // Icecast 2, Icecast KH and RSAS answer the same /status-json.xsl.
            isIcecast(st.engine)
            ? await icecastStats(st)
            : st.engine === "shoutcast1"
              ? await shoutcast1Stats(st)
              : await shoutcastStats(st);
    } catch {
      stats = OFFLINE;
    }

    if (stats.title) {
      return {
        title: stats.title,
        artist: null,
        album: null,
        durationSecs: null,
        listeners: stats.listeners,
        online: true,
        sourceConnected: stats.sourceConnected,
        source: "engine",
      };
    }

    // Only ask the stream (and the file behind it) while something is meant to
    // be on air: the engine answered, or the panel believes the station is
    // running, which is also the case where a stats page is refused while the
    // audio flows perfectly well. A video station is left out on purpose — its
    // ingest is MediaMTX, SRS, Red5 Free, Red5 Pro or NGINX RTMP, it carries no AutoDJ file, and asking a video port for
    // an ICY stream would only stall the page.
    if (st.kind !== "video" && (stats.online || st.status === "running")) {
      // DNAS may serve HTML at / and reserve /;stream for the audio.
      const mounts = isIcecast(st.engine) ? [st.mount || "/"] : ["/;stream", "/"];
      let icy: string | null = null;
      for (const mount of mounts) {
        icy = cleanTitle(await icyTitle(`http://127.0.0.1:${st.port}${mount}`), st);
        if (icy) break;
      }
      if (icy) {
        return {
          title: icy,
          artist: null,
          album: null,
          durationSecs: null,
          listeners: stats.listeners,
          online: stats.online,
          sourceConnected: stats.sourceConnected,
          source: "icy",
        };
      }

      const played = await playingFileNow(st);
      const title = played ? formatTrack(played) : "";
      if (played && title) {
        return {
          title,
          artist: played.artist,
          album: played.album,
          durationSecs: played.durationSecs,
          listeners: stats.listeners,
          online: stats.online,
          sourceConnected: stats.sourceConnected,
          source: "file",
        };
      }
    }

    return {
      title: null,
      artist: null,
      album: null,
      durationSecs: null,
      listeners: stats.listeners,
      online: stats.online,
      sourceConnected: stats.sourceConnected,
      source: null,
    };
  } catch {
    return OFFLINE;
  }
}
