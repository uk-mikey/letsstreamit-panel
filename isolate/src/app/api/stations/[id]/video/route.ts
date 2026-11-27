import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { isResponse } from "@/lib/auth";
import { requireStationApi } from "@/lib/stations";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import {
  ensureIngest,
  hlsBaseUrl,
  ingestRunning,
  newStreamKey,
  restartIngest,
  rewritePlaylist,
  startTestSignal,
  stopTestSignal,
  testSignalRunning,
  videoAvailabilities,
  videoPathFor,
  videoStatus,
} from "@/lib/video";
import { parseFileRequest, upstreamUrl } from "@/lib/hls";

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
    const dir = parsed.path.includes("/")
      ? `${parsed.path.slice(0, parsed.path.lastIndexOf("/"))}/`
      : "";

    const rows = await db().select().from(stations).where(eq(stations.id, id)).limit(1);
    const st = rows[0];
    if (!st || st.kind !== "video") {
      return Response.json({ error: "Video station not found." }, { status: 404 });
    }

    // Only the station's own HLS directory is reachable.
    const upstream = upstreamUrl(
      hlsBaseUrl(),
      videoPathFor(st.streamKey ?? ""),
      parsed,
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
      return new Response(rewritePlaylist(body, st.id, st.streamKey ?? "", dir), {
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
  const ensured = await ensureIngest();
  const status = await videoStatus(st.streamKey);

  return Response.json({
    id: st.id,
    name: st.name,
    streamKey: st.streamKey,
    rtmpPort: Number(process.env.VIDEO_RTMP_PORT || 1935),
    ingestUp: ensured.ok ? ingestRunning() : false,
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

  const ensured = await ensureIngest();
  if (!ensured.ok) return Response.json({ error: ensured.error }, { status: 500 });

  switch (action) {
    case "testsignal-start": {
      if (!st.streamKey) {
        return Response.json({ error: "This station has no stream key." }, { status: 400 });
      }
      const res = startTestSignal(st.id, st.streamKey);
      if (!res.ok) return Response.json({ error: res.error }, { status: 500 });
      return Response.json({ ok: true, message: "Test signal published — go live in a moment." });
    }
    case "testsignal-stop":
      stopTestSignal(st.id);
      return Response.json({ ok: true, message: "Test signal stopped." });
    case "restart-ingest":
      await restartIngest();
      return Response.json({ ok: true, message: "Ingest server restarted." });
    case "rotate-key": {
      const key = newStreamKey();
      await db().update(stations).set({ streamKey: key }).where(eq(stations.id, st.id));
      // Push the new credential into the running config.
      await ensureIngest();
      return Response.json({ ok: true, streamKey: key, message: "Stream key rotated." });
    }
  }
}
