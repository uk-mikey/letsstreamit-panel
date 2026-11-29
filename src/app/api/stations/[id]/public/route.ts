import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { isIcecast, sslPortFor } from "@/lib/streams";
import { isHlsEngine } from "@/lib/engines";
import { getNowPlaying } from "@/lib/nowplaying";
import { publicHost } from "@/lib/settings";
import { tuneInFor } from "@/lib/tune-in";
import { videoStatus } from "@/lib/video";
import { stationCapacity } from "@/lib/capacity";

/**
 * Public, unauthenticated station info for landing pages and embeds.
 * Never exposes source passwords. Poll-friendly (force-dynamic).
 */
export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const rows = await db().select().from(stations).where(eq(stations.id, id)).limit(1);
  const st = rows[0];
  if (!st) return Response.json({ error: "Station not found." }, { status: 404 });

  const now = await getNowPlaying(st);
  // Listener-limit state for the player, from the same cached probe the stream
  // proxy enforces with — so the message a listener sees and the refusal they
  // met are the same fact.
  const capacity = await stationCapacity(st);
  const video = st.kind === "video" ? await videoStatus(st.streamKey, st.engine) : null;

  const requestHost = req.headers.get("x-forwarded-host") || req.headers.get("host") || "localhost";
  const proto = req.headers.get("x-forwarded-proto") || "http";
  const bareHost = await publicHost(requestHost);
  const hlsAudio = st.kind === "audio" && isHlsEngine(st.engine);
  const audioHlsUrl = `${proto}://${requestHost}/api/stations/${st.id}/hls?file=index.m3u8`;
  const directUrl = hlsAudio
    ? audioHlsUrl
    : isIcecast(st.engine)
      ? `http://${bareHost}:${st.port}${st.mount}`
      : `http://${bareHost}:${st.port}/`;

  // Every tune-in link (proxy, TLS, playlist, embed) in one object — the proxy
  // player and third-party sites read the same links the panel shows.
  const tuneIn = await tuneInFor(st, {
    origin: `${proto}://${requestHost}`,
    bareHost,
    probeTls: true,
  });
  // TLS listener is active when certs exist and the derived port answers.
  const candidate = sslPortFor(st);
  const tlsPort: number | null = tuneIn.tlsUrl && !hlsAudio ? candidate : null;

  return Response.json({
    id: st.id,
    name: st.name,
    slug: st.slug,
    tagline: st.tagline,
    accent: st.accent,
    engine: st.engine,
    kind: st.kind,
    status: st.status,
    autodjEnabled: st.autodjEnabled,
    maxListeners: st.maxListeners,
    capacity,
    lowBitrates: isIcecast(st.engine) && !hlsAudio ? [...new Set((st.ladder || "").split(",").map(Number).filter((n) => Number.isInteger(n) && n >= 32 && n < st.bitrate))].sort((a,b) => a-b) : [],
    hasLogo: !!st.logoPath,
    hasBackground: !!st.backgroundPath,
    streamUrl: hlsAudio ? `/api/stations/${st.id}/hls?file=index.m3u8` : `/api/stations/${st.id}/stream`,
    hlsUrl: hlsAudio ? `/api/stations/${st.id}/hls?file=index.m3u8` : null,
    video: video
      ? {
          live: video.live,
          viewers: video.viewers,
          width: video.width,
          height: video.height,
          hlsUrl: `/api/stations/${st.id}/video?file=index.m3u8`,
        }
      : null,
    directUrl,
    tlsPort,
    tuneIn,
    nowPlaying: now,
  });
}
