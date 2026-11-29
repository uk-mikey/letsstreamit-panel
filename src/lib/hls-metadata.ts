/**
 * Timed metadata in the HLS manifests the panel serves.
 *
 * Every player already fetches a manifest from the panel every few seconds, so
 * the manifest is the cheapest place to say what is on air: an
 * `#EXT-X-DATERANGE` marker carrying the track as `X-` attributes. Players that
 * read it (Safari, and anything that surfaces client attributes) show the title
 * on a lock screen, in a car head unit or on Android Auto instead of the station
 * name — which is the difference between a web stream and a radio station.
 *
 * Two deliberate limits:
 *
 *   * **Media playlists only.** A multivariant playlist has no timeline of its
 *     own, so a DATERANGE tag there is meaningless (and spec-invalid). The
 *     master the HLS audio ladder writes is left untouched; each rendition's
 *     playlist carries the marker.
 *   * **The panel's copy, not the file on disk.** ffmpeg writes the playlist;
 *     the panel is what serves it, so the tag is injected on the way out and a
 *     restart or a new segment never has to be rewritten.
 *
 * Pure (no db, no fs, no fetch) so the escaping and placement rules can be
 * checked without a stream — see scripts/verify-hls-metadata.ts.
 */

/** What is on air, as the tag carries it. */
export type HlsTrack = {
  title: string;
  artist?: string | null;
  artwork?: string | null;
  /** When the track started; the tag's START-DATE. Defaults to now. */
  start?: Date | string | null;
};

/** The CLASS every marker this panel writes carries, and the idempotence check. */
export const HLS_TRACK_CLASS = "lss-track";

/**
 * A quoted-string attribute value.
 *
 * HLS attribute values are quoted and may not contain a quote or a line break;
 * a title with either would produce a manifest no player can parse. Backslashes
 * are escaped first so the escape of a quote cannot itself be re-escaped.
 */
export function hlsAttribute(value: string): string {
  return String(value)
    .replace(/[\r\n]+/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .trim();
}

/** A short, stable id for one airing of a track. */
export function hlsTrackId(track: HlsTrack, start: string): string {
  const seed = `${track.title}|${track.artist ?? ""}|${start}`;
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (Math.imul(hash, 31) + seed.charCodeAt(i)) | 0;
  }
  return `lss-${(hash >>> 0).toString(36)}`;
}

/** The `#EXT-X-DATERANGE` line for the track on air. */
export function hlsTrackDaterange(track: HlsTrack, now: Date = new Date()): string {
  const from = track.start ? new Date(track.start) : now;
  const start = Number.isFinite(from.getTime()) ? from : now;
  const iso = start.toISOString();
  const display = track.artist ? `${track.artist} – ${track.title}` : track.title;
  const attributes = [
    `ID="${hlsTrackId(track, iso)}"`,
    `CLASS="${HLS_TRACK_CLASS}"`,
    `START-DATE="${iso}"`,
    `X-TITLE="${hlsAttribute(display)}"`,
  ];
  if (track.artist) attributes.push(`X-ARTIST="${hlsAttribute(track.artist)}"`);
  if (track.artwork) attributes.push(`X-ARTWORK="${hlsAttribute(track.artwork)}"`);
  return `#EXT-X-DATERANGE:${attributes.join(",")}`;
}

/** Whether this manifest is a multivariant playlist rather than a media one. */
export function isMasterPlaylist(playlist: string): boolean {
  return /^#EXT-X-STREAM-INF:/im.test(playlist);
}

/**
 * Put the track marker into a media playlist.
 *
 * Returns the playlist untouched when there is nothing on air, when it is a
 * master playlist, when it is not a playlist at all, or when a marker of ours is
 * already there — so calling this on every request is idempotent and cannot
 * stack duplicate tags into a manifest players are reading.
 */
export function injectHlsMetadata(playlist: string, track: HlsTrack | null, now: Date = new Date()): string {
  if (!track || !track.title.trim()) return playlist;
  if (!/^#EXTM3U/.test(playlist)) return playlist;
  if (isMasterPlaylist(playlist)) return playlist;
  if (playlist.includes(`CLASS="${HLS_TRACK_CLASS}"`)) return playlist;

  const lines = playlist.split("\n");
  const tag = hlsTrackDaterange(track, now);
  // Directly before the first segment's #EXTINF: after every header tag ffmpeg
  // writes (VERSION, TARGETDURATION, MEDIA-SEQUENCE, DISCONTINUITY-SEQUENCE) and
  // inside the timeline the track belongs to. A playlist with no segments yet —
  // an engine that has only just started — gets it at the end, which is still a
  // valid position for the tag.
  let insertAt = lines.length;
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^#EXTINF/.test(line) || (line.trim() !== "" && !line.startsWith("#"))) {
      insertAt = i;
      break;
    }
  }
  lines.splice(insertAt, 0, tag);
  return lines.join("\n");
}

/**
 * A small per-station cache in front of the now-playing lookup.
 *
 * A manifest is fetched every few seconds by every listener; asking the engine
 * for the current track that often would multiply the panel's status polling by
 * the size of the audience. Five seconds is far below the time a track can
 * change and far above the segment interval, so the tag is fresh enough to be
 * right and cheap enough to be always on.
 */
export function createTrackCache(ttlMs = 5000) {
  const seen = new Map<string, { at: number; value: HlsTrack | null }>();
  return async function trackFor(
    stationId: string,
    load: () => Promise<HlsTrack | null>,
    now: number = Date.now()
  ): Promise<HlsTrack | null> {
    const hit = seen.get(stationId);
    if (hit && now - hit.at < ttlMs) return hit.value;
    let value: HlsTrack | null = null;
    try {
      value = await load();
    } catch {
      // A failed lookup is "nothing on air" for this manifest, not an error page.
      value = null;
    }
    seen.set(stationId, { at: now, value });
    return value;
  };
}

/** The cache the HLS routes share, so one station is polled once. */
export const manifestTrack = createTrackCache();
