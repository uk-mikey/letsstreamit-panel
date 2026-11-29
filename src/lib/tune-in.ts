/**
 * Tune-in links for a station, in one place.
 *
 * Every station has several ways in: the HTTPS stream proxy (works in browsers
 * and on any origin), the engine's own port (Icecast mount / Shoutcast root),
 * the optional direct TLS listener, an `.m3u` for desktop players, and an
 * iframe embed. Pages, embeds and the public tune-in API all describe them the
 * same way, so a link never disagrees with the panel's own player.
 */
import { ensureTlsCerts, isIcecast, probePort, sslPortFor } from "./streams";
import { engineLabel, isHlsEngine } from "./engines";

/** The station columns a tune-in link needs (a superset of these also works). */
export type TuneInStation = {
  id: string;
  name: string;
  slug: string | null;
  engine: string;
  kind: string;
  mount: string;
  port: number;
  bitrate: number;
  status: string;
  maxListeners: number;
};

export type TuneIn = {
  station: {
    id: string;
    name: string;
    slug: string | null;
    engine: string;
    kind: string;
    mount: string;
    bitrate: number;
    maxListeners: number;
    status: string;
    onAir: boolean;
    format: "mp3" | "hls";
  };
  /** On-air means the engine reports running — it does not open a socket. */
  onAir: boolean;
  /** Public station page (`/s/<slug>`). */
  page: string;
  /** HTTPS stream proxy — the link to hand to a listener or a browser. */
  streamUrl: string;
  /** Engine's own listener URL on its port. */
  directUrl: string;
  /** Engine's public status page (`IP:port`). */
  statusPageUrl: string;
  /** Direct TLS listener, verified reachable; null when unavailable. */
  tlsUrl: string | null;
  /** Desktop-player playlist (`#EXTM3U`) for this station. */
  playlistUrl: string;
  /** iframe embed URL + ready-to-paste code. */
  embedUrl: string;
  embedCode: string;
  /** This station's tune-in API document. */
  apiUrl: string;
  /** Everything above, as one string a listener can paste anywhere. */
  links: { label: string; url: string }[];
};

export type TuneInContext = {
  /** Absolute panel origin, e.g. `https://radio.example.com`. */
  origin: string;
  /** Bare public host (no scheme/port) used for engine URLs. */
  bareHost: string;
  /** Probe the TLS listener (single-station requests only — lists skip it). */
  probeTls?: boolean;
};

/** iframe embed markup, matching what the station pages publish. */
export function embedCodeFor(origin: string, st: { id: string; name: string }): string {
  return `<iframe src="${origin}/embed/${st.id}" width="100%" height="220" style="border:0;overflow:hidden" allow="autoplay" title="${st.name}"></iframe>`;
}

/** Build every tune-in link for one station. */
export async function tuneInFor(st: TuneInStation, ctx: TuneInContext): Promise<TuneIn> {
  const { origin, bareHost } = ctx;
  const video = st.kind === "video";
  const hlsAudio = !video && isHlsEngine(st.engine);
  const onAir = st.status === "running";
  const page = `/s/${st.slug || st.id}`;
  const streamUrl = `${origin}/api/stations/${st.id}/stream`;
  // Icecast 2, Icecast KH, RSAS and HLS serve the station at its own mount; the
  // DNAS generations answer at the root of the port.
  const directPath = isIcecast(st.engine) ? st.mount : "/";
  const directUrl = `http://${bareHost}:${st.port}${directPath}`;
  const statusPageUrl = `http://${bareHost}:${st.port}/`;
  const apiUrl = `${origin}/api/stations/${st.id}/tune-in`;
  const playlistUrl = `${apiUrl}?format=m3u`;
  const embedUrl = `${origin}/embed/${st.id}`;
  const videoHlsUrl = `${origin}/api/stations/${st.id}/video?file=index.m3u8`;
  const audioHlsUrl = `${origin}/api/stations/${st.id}/hls?file=index.m3u8`;

  // The direct TLS listener only exists once a certificate is installed, and
  // links are only offered when the port actually answers.
  let tlsUrl: string | null = null;
  const tlsPort = sslPortFor(st);
  if (ctx.probeTls && !video && !hlsAudio && tlsPort <= 65535 && ensureTlsCerts() && onAir) {
    if (await probePort(tlsPort)) tlsUrl = `https://${bareHost}:${tlsPort}${directPath}`;
  }

  // A video station's only public media URL is the HLS proxy. Its station port
  // is the panel's own allocation, not an RTMP/HLS listener, so offering a
  // "Direct MediaMTX/SRS/Red5/NGINX stream" link there would be a dead URL for
  // any video engine.
  const links = video
    ? [
        { label: "HLS video stream", url: videoHlsUrl },
        { label: "Station page", url: `${origin}${page}` },
      ]
    : hlsAudio
      ? [
          { label: "HLS audio stream", url: audioHlsUrl },
          { label: "Playlist (.m3u)", url: playlistUrl },
          { label: "Station page", url: `${origin}${page}` },
        ]
      : [
          { label: "HTTPS stream", url: streamUrl },
          ...(tlsUrl ? [{ label: "Direct TLS stream", url: tlsUrl }] : []),
          // The engine's own name, never its id — nobody recognises "icecast-kh" as
          // a server they can tune in to, but "Icecast KH" they do.
          { label: `Direct ${engineLabel(st.engine)} stream`, url: directUrl },
          { label: "Status page", url: statusPageUrl },
          { label: "Playlist (.m3u)", url: playlistUrl },
          { label: "Station page", url: `${origin}${page}` },
        ];

  return {
    station: {
      id: st.id,
      name: st.name,
      slug: st.slug,
      engine: st.engine,
      kind: st.kind,
      mount: st.mount,
      bitrate: st.bitrate,
      maxListeners: st.maxListeners,
      status: st.status,
      onAir,
      format: video || hlsAudio ? "hls" : "mp3",
    },
    onAir,
    page,
    streamUrl: video ? videoHlsUrl : hlsAudio ? audioHlsUrl : streamUrl,
    directUrl: hlsAudio ? audioHlsUrl : directUrl,
    statusPageUrl: hlsAudio ? `${origin}${page}` : statusPageUrl,
    tlsUrl,
    playlistUrl,
    embedUrl,
    embedCode: embedCodeFor(origin, st),
    apiUrl,
    links,
  };
}

/**
 * The same links relative to the panel — for lists and cards that only need the
 * paths (and no probe/settings lookup).
 */
export function tuneInRelative(st: {
  id: string;
  slug: string | null;
  kind: string;
  engine?: string | null;
}): {
  page: string;
  streamUrl: string;
  playlistUrl: string;
  apiUrl: string;
} {
  const video = st.kind === "video";
  const hlsAudio = !video && isHlsEngine(st.engine);
  return {
    page: `/s/${st.slug || st.id}`,
    streamUrl: video
      ? `/api/stations/${st.id}/video?file=index.m3u8`
      : hlsAudio
        ? `/api/stations/${st.id}/hls?file=index.m3u8`
        : `/api/stations/${st.id}/stream`,
    playlistUrl: `/api/stations/${st.id}/tune-in?format=m3u`,
    apiUrl: `/api/stations/${st.id}/tune-in`,
  };
}

/** An `#EXTM3U` playlist pinning the panel's HTTPS stream — VLC, Winamp, iTunes. */
export function playlistFor(stations: TuneIn[]): string {
  const lines = ["#EXTM3U"];
  for (const t of stations) {
    lines.push(`#EXTINF:-1,${t.station.name}`);
    lines.push(t.streamUrl);
  }
  return lines.join("\n") + "\n";
}
