import { NextRequest } from "next/server";
import { isResponse } from "@/lib/auth";
import { requireStationApi } from "@/lib/stations";
import { normalizeVideoEngine } from "@/lib/engines";
import {
  ensureOverlayHls,
  ingestRunning,
  overlayManifestFresh,
  stopOverlayHls,
  videoAvailabilities,
} from "@/lib/video";
import {
  OVERLAY_POSITIONS,
  getOverlaySettings,
  overlayFontFile,
  refreshOverlayText,
  saveOverlaySettings,
  type OverlayPosition,
  type OverlaySettings,
  type OverlayStyle,
} from "@/lib/video-overlay";

export const dynamic = "force-dynamic";

/**
 * GET  /api/stations/<id>/overlay   → saved lower-third settings + current text
 * POST /api/stations/<id>/overlay   → save (owner only)
 *
 * The lower third is drawn by the panel's own ffmpeg bridge, which reads the
 * station's loopback RTMP stream and re-encodes the picture. That works on
 * every video engine (each publishes RTMP on loopback), but costs video CPU,
 * so the response says so in plain words and the card tells the owner the same.
 */
function supportNote(kind: string, font: boolean, ffmpeg: boolean): string {
  if (kind !== "video") return "The lower third is only for live-video stations.";
  if (!ffmpeg) return "ffmpeg is not installed on this server, so the lower third cannot run.";
  if (!font) {
    return "No TrueType font was found on this server. Install fonts-dejavu-core (or the Liberation fonts) to use the lower third.";
  }
  return "The panel reads this station's loopback RTMP stream with ffmpeg and re-encodes the picture with the lower third drawn on it. It shows the station's Now playing title and artist, or the station name when no track is reported. It costs one video CPU core per station.";
}

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id);
  if (isResponse(access)) return access;
  const { st } = access;

  const engine = normalizeVideoEngine(st.engine);
  const settings = await getOverlaySettings(st.id);
  const avail = videoAvailabilities();
  const font = overlayFontFile() !== null;

  // The preview line is what ffmpeg would draw right now; the lookup is
  // throttled and never throws into this route.
  let text: string | null = null;
  if (st.kind === "video") {
    try {
      text = (await refreshOverlayText(st.id)).text;
    } catch {
      text = null;
    }
  }

  return Response.json(
    {
      stationId: st.id,
      kind: st.kind,
      engine,
      supported: st.kind === "video",
      settings,
      text,
      fontAvailable: font,
      ffmpeg: avail.ffmpeg,
      ingestUp: st.kind === "video" ? ingestRunning(engine) : false,
      bridgeRunning: st.kind === "video" && !!st.streamKey && overlayManifestFresh(st.streamKey),
      note: supportNote(st.kind, font, avail.ffmpeg),
    },
    { headers: { "Cache-Control": "private, no-store" } }
  );
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id, { owner: true });
  if (isResponse(access)) return access;
  const { st } = access;
  if (st.kind !== "video") {
    return Response.json({ error: "The lower third is only for live-video stations." }, { status: 400 });
  }

  let body: Record<string, unknown>;
  try {
    const raw = await req.json();
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error();
    body = raw as Record<string, unknown>;
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const current = await getOverlaySettings(st.id);
  const next: OverlaySettings = {
    enabled: typeof body.enabled === "boolean" ? body.enabled : current.enabled,
    position: body.position === undefined ? current.position : (body.position as OverlayPosition),
    style: body.style === undefined ? current.style : (body.style as OverlayStyle),
    showArtist: typeof body.showArtist === "boolean" ? body.showArtist : current.showArtist,
  };
  if (!OVERLAY_POSITIONS.includes(next.position)) {
    return Response.json(
      { error: "Choose bottom left, bottom centre or bottom right." },
      { status: 400 }
    );
  }
  if (next.style !== "dark" && next.style !== "light") {
    return Response.json({ error: "Choose the dark or light style." }, { status: 400 });
  }

  const saved = await saveOverlaySettings(st.id, next);
  const engine = normalizeVideoEngine(st.engine);
  const key = st.streamKey ?? "";
  let message = "";
  let warning: string | null = null;

  if (saved.enabled) {
    if (!key) {
      warning = "This station has no stream key yet, so the lower third cannot start.";
    } else {
      // Restart the bridge either way: a changed position or style has to show
      // on the picture that is already on air, and ffmpeg reads its filter
      // from the command line only at start.
      stopOverlayHls(key);
      const start = await ensureOverlayHls(st.id, key, engine);
      if (!start.ok) {
        warning = start.error;
      } else if (!ingestRunning(engine)) {
        message =
          "Saved. The lower third starts as soon as the video ingest server and the encoder are running.";
      } else {
        message =
          "Saved. The lower third appears on the next picture — give viewers a few seconds to see it.";
      }
    }
  } else {
    if (key) stopOverlayHls(key);
    message = "Saved. The lower third is off; viewers see the plain picture.";
  }

  return Response.json({
    ok: true,
    settings: saved,
    message,
    warning,
    note: supportNote(st.kind, overlayFontFile() !== null, videoAvailabilities().ffmpeg),
  });
}
