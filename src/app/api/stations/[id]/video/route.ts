import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { isResponse } from "@/lib/auth";
import { requireStationApi } from "@/lib/stations";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import {
  ensureIngest,
  ensureOverlayHls,
  stopOverlayHls,
  overlayManifestFresh,
  readOverlayHlsFile,
  waitForOverlayManifest,
  stopRed5FreeHls,
  ensureRed5FreeHls,
  hlsBaseUrl,
  ingestRunning,
  newStreamKey,
  readRed5FreeHlsFile,
  red5FreeManifestFresh,
  resolveHlsFile,
  restartIngest,
  rewritePlaylist,
  rtmpPortFor,
  rtmpQueryFor,
  srtPortFor,
  startTestSignal,
  stopTestSignal,
  testSignalRunning,
  videoAvailabilities,
  videoPathFor,
  videoStatus,
} from "@/lib/video";
import { parseFileRequest, upstreamUrl, rewritePlaylist as rewriteHlsFiles } from "@/lib/hls";
import { injectHlsMetadata, manifestTrack } from "@/lib/hls-metadata";
import { getOverlaySettings, refreshOverlayText } from "@/lib/video-overlay";
import { getNowPlaying } from "@/lib/nowplaying";
import type { StationRow } from "@/lib/types";
import { normalizeVideoEngine } from "@/lib/engines";

const ACTIONS = ["testsignal-start", "testsignal-stop", "restart-ingest", "rotate-key"] as const;
type Action = (typeof ACTIONS)[number];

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
 * GET  /api/stations/<id>/video?file=<name>   → public HLS proxy (viewers)
 * GET  /api/stations/<id>/video                → ingest status (owner/admin)
 * POST /api/stations/<id>/video { action }     → test signal / restart / rotate
 *
 * The HLS proxy relays MediaMTX's manifests and segments over the panel's own
 * HTTPS origin: no extra public port for viewers, no mixed content, works
 * behind nginx. Segment URIs inside the manifest are rewritten to this route.
 *
 * The test signal publishes an ffmpeg-generated pattern to the station's own
 * RTMP path using its stream key, which proves ingest → HLS → player end to
 * end without needing a camera or OBS.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const file = req.nextUrl.searchParams.get("file");

  // ---- public HLS proxy -------------------------------------------------
  if (file !== null) {
    const parsed = parseFileRequest(file);
    if (!parsed) {
      return Response.json({ error: "Invalid HLS path." }, { status: 400 });
    }
    const name = parsed.path.split("/").pop() ?? "";
    const isManifest = name.toLowerCase().endsWith(".m3u8");

    const rows = await db().select().from(stations).where(eq(stations.id, id)).limit(1);
    const st = rows[0];
    if (!st || st.kind !== "video") {
      return Response.json({ error: "Video station not found." }, { status: 404 });
    }
    const engine = normalizeVideoEngine(st.engine);

    // ---- now-playing lower third -------------------------------------------
    // When the overlay is on, viewers get the picture from the panel's own
    // ffmpeg bridge: one flat directory per stream key with index.m3u8 and
    // segment-N.ts, already carrying the burned-in text. The engine's own HLS
    // is bypassed here, so every engine takes the same path.
    const overlay = await getOverlaySettings(st.id);
    if (overlay.enabled) {
      const key = st.streamKey ?? "";
      const overlayFile = parsed.path;
      if (overlayFile !== "index.m3u8" && !/^segment-\d+\.ts$/.test(overlayFile)) {
        return Response.json({ error: "Not found." }, { status: 404 });
      }
      const start = await ensureOverlayHls(st.id, key, engine);
      if (!start.ok) return Response.json({ error: start.error }, { status: 502 });
      if (isManifest && !overlayManifestFresh(key)) {
        // First request after the bridge starts: give ffmpeg a moment to write
        // its first playlist instead of failing the player's first load.
        await waitForOverlayManifest(key, 6_000);
      }
      const body = readOverlayHlsFile(key, overlayFile);
      if (!body || (isManifest && !overlayManifestFresh(key))) {
        return Response.json({ error: "This station is not live right now." }, { status: 404 });
      }
      if (isManifest) {
        const track = await manifestTrack(st.id, async () => {
          const now = await getNowPlaying(st as unknown as StationRow);
          return now.title ? { title: now.title, artist: now.artist } : null;
        });
        // Manifest requests arrive every second or two while anyone watches;
        // this is what moves the lower third to the next track without a
        // scheduler hook or a bridge restart (the lookup is throttled).
        try {
          await refreshOverlayText(st.id);
        } catch {
          /* the previous text stays until the next request */
        }
        return new Response(
          injectHlsMetadata(rewriteHlsFiles(body.toString("utf8"), { stationId: st.id, stationPath: "", dir: "" }), track),
          {
            status: 200,
            headers: {
              "Content-Type": "application/vnd.apple.mpegurl",
              "Cache-Control": `no-cache, max-age=${MANIFEST_TTL}`,
              "Access-Control-Allow-Origin": "*",
            },
          }
        );
      }
      return new Response(new Uint8Array(body), {
        status: 200,
        headers: {
          "Content-Type": "video/mp2t",
          "Cache-Control": `public, max-age=${SEGMENT_TTL}`,
          "Access-Control-Allow-Origin": "*",
        },
      });
    }

    // nginx-rtmp writes its manifest below /hls rather than /live; both folders
    // sit beside their segments, unlike MediaMTX's per-path directory.
    const liveFolder = engine === "srs" || engine === "red5";
    // The player always asks for index.m3u8. SRS, Red5 and nginx alias it to
    // <stream>.m3u8, and only this station's own manifest/segments are
    // admitted; MediaMTX already isolates stations by directory.
    const resolvedPath = resolveHlsFile(engine, st.streamKey ?? "", parsed.path);
    if (resolvedPath === null) return Response.json({ error: "Not found." }, { status: 404 });
    const resolved = { ...parsed, path: resolvedPath };
    const dir = resolved.path.includes("/")
      ? `${resolved.path.slice(0, resolved.path.lastIndexOf("/"))}/`
      : "";
    // The track on air rides in the manifest (see src/lib/hls-metadata.ts), one
    // cached lookup per station rather than one per manifest request. Segments
    // never need it, so it is only asked for when a manifest is being served.
    const track = isManifest
      ? await manifestTrack(st.id, async () => {
          const now = await getNowPlaying(st as unknown as StationRow);
          return now.title ? { title: now.title, artist: now.artist } : null;
        })
      : null;

    // Red5 Free has no HLS output of its own. Its bridge is a local ffmpeg
    // process writing a per-station directory, so read the file directly
    // instead of fetching an ingest HTTP listener that does not exist.
    if (engine === "red5free") {
      const start = ensureRed5FreeHls(st.streamKey ?? "");
      if (!start.ok) {
        return Response.json({ error: start.error }, { status: 502 });
      }
      if (isManifest && !red5FreeManifestFresh(st.streamKey ?? "")) {
        return Response.json({ error: "This station is not live right now." }, { status: 404 });
      }
      const body = readRed5FreeHlsFile(st.streamKey ?? "", resolved.path);
      if (!body) {
        return Response.json({ error: "This station is not live right now." }, { status: 404 });
      }
      if (isManifest) {
        return new Response(
          injectHlsMetadata(rewritePlaylist(body.toString("utf8"), st.id, st.streamKey ?? "", "", engine), track),
          {
            status: 200,
            headers: {
              "Content-Type": "application/vnd.apple.mpegurl",
              "Cache-Control": `no-cache, max-age=${MANIFEST_TTL}`,
              "Access-Control-Allow-Origin": "*",
            },
          }
        );
      }
      return new Response(new Uint8Array(body), {
        status: 200,
        headers: {
          "Content-Type": contentType(name),
          "Cache-Control": `public, max-age=${SEGMENT_TTL}`,
          "Access-Control-Allow-Origin": "*",
        },
      });
    }

    // Only the station's own HLS directory is reachable.
    const upstream = upstreamUrl(
      hlsBaseUrl(engine),
      engine === "nginx" ? "hls" : liveFolder ? "live" : videoPathFor(st.streamKey ?? ""),
      resolved,
      // Low-Latency HLS blocking reloads (_HLS_msn / _HLS_part / _HLS_skip)
      // are appended by the player to the manifest URL — forward them so the
      // server can hold the request instead of making the player poll.
      req.nextUrl.searchParams
    );
    const ctrl = new AbortController();
    // Manifest requests may be held open by a blocking reload.
    const timeout = isManifest ? 20_000 : 8_000;
    const timer = setTimeout(() => ctrl.abort(), timeout);
    let res: Response;
    try {
      res = await fetch(upstream, { signal: ctrl.signal, cache: "no-store" });
    } catch {
      clearTimeout(timer);
      return Response.json({ error: "Video ingest is not responding." }, { status: 502 });
    }
    clearTimeout(timer);

    if (!res.ok) {
      // 404/401 here means "nobody is publishing this path" — the normal
      // offline case (a stale session id simply stops resolving).
      return Response.json(
        {
          error:
            res.status === 404 || res.status === 401
              ? "This station is not live right now."
              : "Video unavailable.",
        },
        { status: res.status === 404 || res.status === 401 ? 404 : 502 }
      );
    }

    if (isManifest) {
      const body = await res.text();
      return new Response(injectHlsMetadata(rewritePlaylist(body, st.id, st.streamKey ?? "", dir, engine), track), {
        status: 200,
        headers: {
          "Content-Type": "application/vnd.apple.mpegurl",
          "Cache-Control": `no-cache, max-age=${MANIFEST_TTL}`,
          "Access-Control-Allow-Origin": "*",
        },
      });
    }

    return new Response(res.body, {
      status: 200,
      headers: {
        "Content-Type": contentType(name),
        "Cache-Control": `public, max-age=${SEGMENT_TTL}`,
        "Access-Control-Allow-Origin": "*",
      },
    });
  }

  // ---- operator status (owner, admin or DJ crew) ------------------------
  const access = await requireStationApi(id);
  if (isResponse(access)) return access;
  const st = access.st;
  if (st.kind !== "video") {
    return Response.json({ error: "This is not a video station." }, { status: 400 });
  }

  // The config is (re)generated here so a newly created video station gets its
  // ingest path without a panel restart.
  const engine = normalizeVideoEngine(st.engine);
  const ensured = await ensureIngest(engine);
  const status = await videoStatus(st.streamKey, engine);

  return Response.json({
    id: st.id,
    name: st.name,
    // What the DJ pastes into OBS's "Stream key" field: the same path the
    // ingest config and SRS's on_publish check use. The raw database key is
    // never the publish path, so returning it here made a correct-looking OBS
    // setup publish to a path the engine did not authorise.
    streamKey: videoPathFor(st.streamKey ?? ""),
    engine,
    rtmpPort: rtmpPortFor(engine),
    // MediaMTX also answers SRT on one UDP port; 0 for the engines that do not.
    srtPort: srtPortFor(engine),
    // Red5 needs its simple-auth username/password on the RTMP app URL; the
    // other engines leave this empty.
    rtmpQuery: rtmpQueryFor(engine),
    ingestUp: ensured.ok ? ingestRunning(engine) : false,
    ingestError: ensured.ok ? null : ensured.error,
    avail: videoAvailabilities(),
    testSignal: testSignalRunning(st.id),
    live: status.live,
    viewers: status.viewers,
    width: status.width,
    height: status.height,
  });
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id);
  if (isResponse(access)) return access;
  const st = access.st;

  let body: { action?: unknown };
  try {
    body = await req.json();
  } catch {
    body = {};
  }
  const action = body.action as Action;
  if (!ACTIONS.includes(action)) {
    return Response.json(
      {
        error:
          "Unknown video action — use testsignal-start, testsignal-stop, restart-ingest or rotate-key.",
      },
      { status: 400 }
    );
  }

  if (st.kind !== "video") {
    return Response.json({ error: "This is not a video station." }, { status: 400 });
  }

  const engine = normalizeVideoEngine(st.engine);
  const ensured = await ensureIngest(engine);
  if (!ensured.ok) return Response.json({ error: ensured.error }, { status: 500 });

  switch (action) {
    case "testsignal-start": {
      if (!st.streamKey) {
        return Response.json({ error: "This station has no stream key." }, { status: 400 });
      }
      const res = startTestSignal(st.id, st.streamKey, engine);
      if (!res.ok) return Response.json({ error: res.error }, { status: 500 });
      return Response.json({ ok: true, message: "Test signal published — go live in a moment." });
    }
    case "testsignal-stop":
      stopTestSignal(st.id);
      return Response.json({ ok: true, message: "Test signal stopped." });
    case "restart-ingest":
      await restartIngest(engine);
      return Response.json({ ok: true, message: "Ingest server restarted." });
    case "rotate-key": {
      const key = newStreamKey();
      if (engine === "red5free" && st.streamKey) stopRed5FreeHls(st.streamKey);
      // The lower-third bridge is tied to the old stream key; stop it with the
      // old picture so no segment from the previous key can still be served.
      if (st.streamKey) stopOverlayHls(st.streamKey);
      await db().update(stations).set({ streamKey: key }).where(eq(stations.id, st.id));
      // Push the new credential into the running config. MediaMTX's watcher
      // picks it up; SRS checks it from the database on the next publish.
      await ensureIngest(engine);
      return Response.json({ ok: true, streamKey: videoPathFor(key), message: "Stream key rotated." });
    }
  }
}
