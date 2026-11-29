import { NextRequest } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { hlsAudioDir } from "@/lib/streams";
import { isHlsEngine } from "@/lib/engines";
import { parseFileRequest, rewriteAudioPlaylist } from "@/lib/hls";
import { injectHlsMetadata, manifestTrack } from "@/lib/hls-metadata";
import { getNowPlaying } from "@/lib/nowplaying";
import type { StationRow } from "@/lib/types";
import { getCurrentUser } from "@/lib/auth";
import { activeMembership, stationHasTiers } from "@/lib/memberships";

export const dynamic = "force-dynamic";

const SEGMENT_TTL = 5;
const MANIFEST_TTL = 1;

function contentType(file: string): string {
  const lower = file.toLowerCase();
  if (lower.endsWith(".m3u8")) return "application/vnd.apple.mpegurl";
  if (lower.endsWith(".ts")) return "video/mp2t";
  if (lower.endsWith(".m4s") || lower.endsWith(".mp4")) return "video/mp4";
  if (lower.endsWith(".aac")) return "audio/aac";
  return "application/octet-stream";
}

/**
 * GET /api/stations/<id>/hls?file=index.m3u8
 *
 * The public side of the HLS audio engine. ffmpeg writes a normal HLS manifest
 * and MPEG-TS segments into the station's runtime directory; this route serves
 * them from the panel's own HTTPS origin, so listeners need no second port and
 * a page on HTTPS never gets mixed-content playback. The manifest's relative
 * segment names are rewritten to this same route.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const file = req.nextUrl.searchParams.get("file");
  if (!file) {
    return Response.json({ error: "Missing HLS file." }, { status: 400 });
  }
  const parsed = parseFileRequest(file);
  if (!parsed) {
    return Response.json({ error: "Invalid HLS path." }, { status: 400 });
  }

  const rows = await db().select().from(stations).where(eq(stations.id, id)).limit(1);
  const st = rows[0];
  if (!st || !isHlsEngine(st.engine) || st.kind !== "audio") {
    return Response.json({ error: "HLS audio station not found." }, { status: 404 });
  }

  // The segment route is public by default, but a subscriber-only station keeps
  // the same gate as /stream: a browser player sends its session cookie on every
  // manifest and segment request, so this cannot become a way around the paywall.
  if (st.subscriberOnly) {
    const user = await getCurrentUser();
    if (!user) {
      return Response.json(
        { error: "This station is for subscribers only. Sign in to listen." },
        { status: 401 }
      );
    }
    const privileged = user.role === "admin" || user.id === st.userId;
    if (!privileged && (await stationHasTiers(st.id))) {
      const member = await activeMembership(user.id, st.id);
      if (!member) {
        return Response.json(
          { error: "A listener membership is required to hear this station." },
          { status: 402 }
        );
      }
    }
  }

  const privateStation = st.subscriberOnly;
  const root = path.resolve(hlsAudioDir(st.id));
  const target = path.resolve(root, parsed.path);
  if (!target.startsWith(root + path.sep)) {
    return Response.json({ error: "Invalid HLS path." }, { status: 400 });
  }

  let body: Buffer;
  try {
    // Segments are a few hundred KB every few seconds; the async read keeps the
    // panel's event loop free while several HLS listeners fetch at once.
    body = await fs.promises.readFile(target);
  } catch {
    // No source has connected yet, or the station is stopped. HLS.js treats a
    // 404 as an offline station and retries; a JSON body is enough to explain
    // it in the network panel without pretending the file exists.
    return Response.json(
      { error: st.status === "running" ? "This station is not live right now." : "Station is stopped." },
      { status: 404 }
    );
  }

  if (parsed.path.toLowerCase().endsWith(".m3u8")) {
    const dir = path.posix.dirname(parsed.path) === "." ? "" : path.posix.dirname(parsed.path);
    // The track on air rides in the manifest as an EXT-X-DATERANGE marker, so a
    // player that shows client attributes (Safari, car head units) names the song
    // instead of the station. The lookup is cached per station for five seconds:
    // a manifest is fetched far more often than a track can change.
    const track = await manifestTrack(st.id, async () => {
      const now = await getNowPlaying(st as unknown as StationRow);
      return now.title ? { title: now.title, artist: now.artist } : null;
    });
    return new Response(injectHlsMetadata(rewriteAudioPlaylist(body.toString("utf8"), st.id, dir), track), {
      status: 200,
      headers: {
        "Content-Type": "application/vnd.apple.mpegurl",
        "Cache-Control": privateStation ? "private, no-store" : `no-cache, max-age=${MANIFEST_TTL}`,
        "Access-Control-Allow-Origin": "*",
      },
    });
  }

  return new Response(new Uint8Array(body), {
    status: 200,
    headers: {
      "Content-Type": contentType(parsed.path),
      "Content-Length": String(body.length),
      "Cache-Control": privateStation ? "private, no-store" : `public, max-age=${SEGMENT_TTL}`,
      "Access-Control-Allow-Origin": "*",
    },
  });
}

export function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
    },
  });
}
