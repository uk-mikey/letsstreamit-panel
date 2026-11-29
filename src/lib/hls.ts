/**
 * HLS playlist rewriting and file-request parsing for the panel's proxy.
 *
 * MediaMTX serves manifests and segments over HTTP on loopback; the panel
 * relays them on its own origin so viewers need no extra port and get
 * same-origin HTTPS. That means every URI inside a manifest has to point back
 * at the panel instead of at the ingest server.
 *
 * Two facts about MediaMTX's HLS output drive this module (verified against
 * MediaMTX v1.21.1):
 *   1. `index.m3u8` is a *multivariant* playlist that points at per-track
 *      sub-playlists (`video1_stream.m3u8`, `audio2_stream.m3u8`).
 *   2. Every sub-playlist, init segment and part carries a `session=<uuid>`
 *      query parameter, and the server answers 401 "session not found"
 *      without it. Segment URIs therefore have to keep their query string.
 *
 * Deliberately dependency-free (no db, no fs) so the rules can be exercised
 * on their own.
 */

export type RewriteOptions = {
  /** Station id used to build the panel-side proxy path. */
  stationId: string;
  /** The station's MediaMTX path — which is its unguessable stream key. */
  stationPath: string;
  /**
   * Directory of the manifest being rewritten, relative to the station's HLS
   * directory ("" at the top level). Relative URIs resolve against it.
   */
  dir?: string;
};

export function proxyUrlFor(stationId: string, file: string): string {
  return `/api/stations/${stationId}/video?file=${encodeURIComponent(file)}`;
}

/** The panel-side URL of one audio-HLS file. */
export function audioProxyUrlFor(stationId: string, file: string): string {
  return `/api/stations/${stationId}/hls?file=${encodeURIComponent(file)}`;
}

/**
 * Point an audio HLS playlist's relative URIs back at the panel route. HLS
 * players resolve a bare `segment_00000.ts` against the manifest URL, which
 * would drop the `?file=` query; rewriting every URI is what keeps segments
 * behind the same-origin proxy.
 */
export function rewriteAudioPlaylist(body: string, stationId: string, dir = ""): string {
  const resolve = (raw: string): string => {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("data:") || trimmed.startsWith("#")) return raw;
    let pathPart = trimmed;
    let query = "";
    try {
      const url = new URL(trimmed, "http://panel.invalid/");
      pathPart = url.pathname;
      query = url.search;
    } catch {
      /* relative file names are the normal case */
    }
    const base = dir ? `${dir.replace(/\/+$/, "")}/` : "";
    const joined = `${base}${pathPart.replace(/^\/+/, "")}`;
    // The packager writes one flat directory, but normalising here keeps a
    // hand-built manifest with subdirectories from escaping the station's HLS
    // directory once the route resolves it.
    const parts: string[] = [];
    for (const part of joined.split("/")) {
      if (!part || part === ".") continue;
      if (part === "..") parts.pop();
      else parts.push(part);
    }
    return audioProxyUrlFor(stationId, parts.join("/") + query);
  };

  return body
    .split("\n")
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (!trimmed.startsWith("#")) return resolve(trimmed);
      return line.replace(/URI="([^"]+)"/g, (_match, uri: string) => {
        return `URI="${resolve(uri)}"`;
      });
    })
    .join("\n");
}

/** Turn one manifest URI into a panel URL, preserving any query string. */
export function resolvePlaylistUri(uri: string, opts: RewriteOptions): string {
  const { stationId, stationPath } = opts;
  const dir = opts.dir ?? "";

  // Drop any absolute MediaMTX prefix (scheme, host and the station path).
  let rel = uri;
  const schemeAt = rel.indexOf("://");
  if (schemeAt >= 0) {
    const afterHost = rel.indexOf("/", schemeAt + 3);
    rel = afterHost >= 0 ? rel.slice(afterHost + 1) : "";
  }
  rel = rel.startsWith("/") ? rel.slice(1) : rel;

  const marker = `${stationPath}/`;
  const at = rel.indexOf(marker);
  if (at >= 0) rel = rel.slice(at + marker.length);

  // A relative URI resolves against the manifest's own directory.
  if (dir && rel.startsWith(dir)) rel = rel.slice(dir.length);

  return proxyUrlFor(stationId, dir + rel);
}

export function rewritePlaylist(body: string, opts: RewriteOptions): string {
  return body
    .split("\n")
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      // Variant, segment and low-latency part lines are bare URIs.
      if (!trimmed.startsWith("#")) return resolvePlaylistUri(trimmed, opts);
      // EXT-X-MAP and EXT-X-KEY carry a URI="…" attribute.
      return line.replace(/URI="([^"]+)"/g, (_m, uri: string) => {
        return `URI="${resolvePlaylistUri(uri, opts)}"`;
      });
    })
    .join("\n");
}

/** A file name as MediaMTX emits it: hex/word characters, dots and dashes. */
const FILE_RE = /^[A-Za-z0-9._-]+$/;

export type ParsedFileRequest = { path: string; query: string };

/**
 * Split the proxy's `file` parameter into a path and a query string.
 * Returns null when the request tries to escape the station's directory.
 *
 * The query carries MediaMTX's `session` parameter and must be forwarded
 * verbatim; only the path portion is validated.
 */
export function parseFileRequest(file: string): ParsedFileRequest | null {
  if (!file) return null;
  const q = file.indexOf("?");
  const pathPart = q >= 0 ? file.slice(0, q) : file;
  const query = q >= 0 ? file.slice(q + 1) : "";

  const segments = pathPart.split("/").filter(Boolean);
  if (segments.length === 0 || segments.length > 3) return null;
  for (const s of segments) {
    // ".." passes FILE_RE; rejecting it here keeps a crafted request from
    // walking out of the station's HLS directory before the route resolves it.
    if (s === "." || s === ".." || !FILE_RE.test(s)) return null;
  }
  return { path: segments.join("/"), query };
}

/**
 * Upstream URL for a validated file request against the ingest server.
 *
 * `extra` carries the player's Low-Latency HLS blocking-reload parameters
 * (_HLS_msn, _HLS_part, _HLS_skip); they are forwarded verbatim so the ingest
 * server can hold the request instead of forcing blind polling.
 */
export function upstreamUrl(
  hlsBase: string,
  stationPath: string,
  req: ParsedFileRequest,
  extra?: URLSearchParams
): string {
  // cookieCheck=1 skips MediaMTX's redirect-to-set-cookie hop.
  const params = new URLSearchParams(req.query);
  params.set("cookieCheck", "1");
  if (extra) {
    for (const [key, value] of extra) {
      if (key.startsWith("_HLS_")) params.set(key, value);
    }
  }
  return `${hlsBase}/${stationPath}/${req.path}?${params.toString()}`;
}
