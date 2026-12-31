"use client";

import { useEffect, useState } from "react";
import { Alert } from "@/components/ui";
import { HeadingIcon } from "@/components/heading-icon";

type OverlayPosition = "bottom-left" | "bottom-center" | "bottom-right";
type OverlayStyle = "dark" | "light";

type OverlayState = {
  supported: boolean;
  engine: string;
  settings: {
    enabled: boolean;
    position: OverlayPosition;
    style: OverlayStyle;
    showArtist: boolean;
  };
  text: string | null;
  fontAvailable: boolean;
  ffmpeg: boolean;
  ingestUp: boolean;
  bridgeRunning: boolean;
  note: string;
};

const POSITIONS: { value: OverlayPosition; label: string }[] = [
  { value: "bottom-left", label: "Bottom left" },
  { value: "bottom-center", label: "Bottom centre" },
  { value: "bottom-right", label: "Bottom right" },
];

/**
 * The lower-third card on a video station's page: toggle, position, style and
 * a preview of exactly what the panel's ffmpeg bridge will draw. It only
 * shows what the API reports; when the server has no font, ffmpeg or ingest,
 * the note says so instead of the card pretending the overlay will work.
 */
export function VideoOverlayCard({ stationId }: { stationId: string }) {
  const endpoint = `/api/stations/${stationId}/overlay`;
  const [state, setState] = useState<OverlayState | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [position, setPosition] = useState<OverlayPosition>("bottom-left");
  const [style, setStyle] = useState<OverlayStyle>("dark");
  const [showArtist, setShowArtist] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [loadError, setLoadError] = useState("");

  // The form is filled from the first answer only: a poll must never overwrite
  // changes the owner has made but not saved yet.
  useEffect(() => {
    let alive = true;
    let filled = false;
    const tick = async () => {
      try {
        const res = await fetch(endpoint, { cache: "no-store" });
        const body = await res.json();
        if (!res.ok) throw new Error(body.error || "Could not load the overlay settings.");
        if (!alive) return;
        setState(body as OverlayState);
        setLoadError("");
        if (!filled) {
          filled = true;
          const s = (body as OverlayState).settings;
          setEnabled(s.enabled);
          setPosition(s.position);
          setStyle(s.style);
          setShowArtist(s.showArtist);
        }
      } catch (err) {
        if (alive) setLoadError(err instanceof Error ? err.message : "Could not load the overlay settings.");
      }
    };
    void tick();
    const iv = setInterval(tick, 10_000);
    return () => {
      alive = false;
      clearInterval(iv);
    };
  }, [endpoint]);

  async function save() {
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled, position, style, showArtist }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || "Could not save the overlay settings.");
      if (body.warning) setMsg({ kind: "error", text: body.warning });
      else setMsg({ kind: "ok", text: body.message || "Saved." });
      setState((prev) =>
        prev ? { ...prev, settings: body.settings, note: body.note ?? prev.note } : prev
      );
    } catch (err) {
      setMsg({ kind: "error", text: err instanceof Error ? err.message : "Network error." });
    } finally {
      setBusy(false);
    }
  }

  if (!state && loadError) {
    return (
      <div className="mt-6">
        <Alert>{loadError}</Alert>
      </div>
    );
  }

  const previewLines = (state?.text ?? "").split("\n").filter(Boolean);
  const positionClass =
    position === "bottom-center"
      ? "bottom-3 left-1/2 -translate-x-1/2"
      : position === "bottom-right"
        ? "bottom-3 right-3"
        : "bottom-3 left-3";
  const boxClass =
    style === "light"
      ? "bg-white/75 text-black"
      : "bg-black/55 text-white";
  const shorten = (line: string) => (line.length > 46 ? `${line.slice(0, 45).trimEnd()}…` : line);

  return (
    <div className="card mt-6 p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-bold">
            <HeadingIcon icon="🏷️" />
            Now-playing lower third
          </h2>
          <p className="mt-1 text-sm text-muted">
            Burn the track title and artist into the picture, so viewers see what is playing.
          </p>
        </div>
        <span className={`badge ${state?.settings.enabled ? "badge-ok" : ""}`}>
          {state?.settings.enabled ? "Overlay on" : "Overlay off"}
        </span>
      </div>

      {state?.note ? <p className="mt-3 text-xs leading-relaxed text-muted">{state.note}</p> : null}

      <div className="mt-4 grid gap-5 lg:grid-cols-2">
        {/* Preview: a dark 16:9 placeholder picture with the lower third drawn
            at the saved position, using the same wording ffmpeg is given. */}
        <div>
          <div
            className="relative aspect-video w-full overflow-hidden rounded-xl border border-edge bg-gradient-to-br from-slate-700 via-slate-800 to-slate-950"
            aria-label="Lower-third preview"
          >
            <span className="absolute left-3 top-3 rounded bg-red-600 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white">
              Live preview
            </span>
            <div
              className={`absolute max-w-[85%] rounded-[6px] px-3 py-2 text-left text-xs leading-snug ${positionClass} ${boxClass}`}
            >
              {previewLines.length ? (
                previewLines.map((line, i) => (
                  <div key={i} className={i === 0 ? "font-bold" : ""}>
                    {shorten(line)}
                  </div>
                ))
              ) : (
                <div className="opacity-70">Your station name or track title appears here</div>
              )}
            </div>
          </div>
          <p className="mt-2 text-xs text-muted">
            The preview uses the current text. Font size and position on the real picture follow the
            stream&apos;s height.
          </p>
        </div>

        <div className="space-y-4">
          <label className="flex items-start gap-3 rounded-xl border border-edge bg-raised p-3.5">
            <input
              type="checkbox"
              className="mt-1"
              checked={enabled}
              disabled={busy || !state?.supported}
              onChange={(e) => setEnabled(e.target.checked)}
            />
            <span>
              <span className="block text-sm font-semibold">Draw the lower third on the picture</span>
              <span className="mt-0.5 block text-xs text-muted">
                Re-encodes the video with ffmpeg. Turn it off to go back to the plain picture.
              </span>
            </span>
          </label>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="text-[11px] uppercase tracking-wider text-muted">Position</span>
              <select
                className="input mt-1 w-full"
                value={position}
                disabled={busy}
                onChange={(e) => setPosition(e.target.value as OverlayPosition)}
              >
                {POSITIONS.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="text-[11px] uppercase tracking-wider text-muted">Style</span>
              <select
                className="input mt-1 w-full"
                value={style}
                disabled={busy}
                onChange={(e) => setStyle(e.target.value as OverlayStyle)}
              >
                <option value="dark">Dark box, white text</option>
                <option value="light">Light box, black text</option>
              </select>
            </label>
          </div>

          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={showArtist}
              disabled={busy}
              onChange={(e) => setShowArtist(e.target.checked)}
            />
            Show the artist on a second line
          </label>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              className="btn btn-primary !py-1.5 !text-sm"
              disabled={busy || !state?.supported}
              onClick={() => void save()}
            >
              {busy ? "Saving…" : "Save overlay"}
            </button>
            {state ? (
              <span className="text-xs text-muted">
                {state.settings.enabled
                  ? state.bridgeRunning
                    ? "Overlay picture is live."
                    : state.ingestUp
                      ? "Overlay picture starts when an encoder publishes."
                      : "Video ingest server is not running."
                  : "No overlay picture is running."}
              </span>
            ) : null}
          </div>

          {msg ? <Alert kind={msg.kind}>{msg.text}</Alert> : null}
        </div>
      </div>
    </div>
  );
}
