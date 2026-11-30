"use client";

import { useEffect, useRef, useState } from "react";
import { Alert } from "@/components/ui";
import { HeadingIcon } from "@/components/heading-icon";

const MIME_CANDIDATES = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"];

function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  // Chunked so a large buffer cannot blow the argument limit of String.fromCharCode.
  let binary = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

/**
 * Go live from the browser (src/lib/browser-source.ts): record the microphone,
 * send one-second Opus chunks to the panel, let its ffmpeg publish to the
 * station's mount. No encoder to install, no source password in the browser.
 *
 * It takes the mount, which is the point — so the card says loudly that an
 * AutoDJ or an encoder already publishing will be replaced, and the Stop button
 * hands the stream back rather than leaving a silent harbour source connected.
 */
export function BrowserGoLive({ stationId }: { stationId: string }) {
  const [live, setLive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [seconds, setSeconds] = useState(0);
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const sessionId = useRef("");
  const uploads = useRef<Promise<void>>(Promise.resolve());
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const active = recorder.current;
      recorder.current = null;
      if (active && active.state !== "inactive") active.stop();
      stream.current?.getTracks().forEach((track) => track.stop());
      stream.current = null;
      const id = sessionId.current;
      sessionId.current = "";
      if (id) {
        // Best effort on unload; the server also expires the session on its own.
        void fetch(`/api/stations/${stationId}/source?sessionId=${encodeURIComponent(id)}`, {
          method: "DELETE",
          keepalive: true,
        }).catch(() => {});
      }
    };
  }, [stationId]);

  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => setSeconds((value) => value + 1), 1000);
    return () => clearInterval(timer);
  }, [live]);

  async function start() {
    setBusy(true);
    setError("");
    setNote("");
    try {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        throw new Error("Browser go-live needs HTTPS (or localhost) and microphone permission.");
      }
      const mimeType = MIME_CANDIDATES.find((type) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(type));
      if (!mimeType) throw new Error("This browser cannot record audio. Try Chrome or Firefox on desktop.");

      const started = await fetch(`/api/stations/${stationId}/source`, { method: "POST" });
      const startBody = (await started.json()) as { sessionId?: string; error?: string };
      if (!started.ok || !startBody.sessionId) throw new Error(startBody.error || "The panel refused the session.");
      sessionId.current = startBody.sessionId;

      const media = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      stream.current = media;
      const rec = new MediaRecorder(media, { mimeType, audioBitsPerSecond: 128000 });
      recorder.current = rec;

      rec.ondataavailable = (event) => {
        if (!event.data || event.data.size === 0) return;
        const id = sessionId.current;
        if (!id) return;
        // Sequential uploads keep the chunks in recording order — the encoder
        // reads one continuous stream, so reordering would corrupt it.
        uploads.current = uploads.current
          .then(async () => {
            const audio = toBase64(await event.data.arrayBuffer());
            await fetch(`/api/stations/${stationId}/source`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ sessionId: id, audio }),
            });
          })
          .catch(() => {});
      };
      rec.onerror = () => {
        if (mounted.current) setError("Recording stopped unexpectedly. Press stop, then go live again.");
      };
      rec.start(1000);
      setSeconds(0);
      setLive(true);
      setNote("You are on air. Keep this tab open — closing it ends the broadcast.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not start.");
      const id = sessionId.current;
      sessionId.current = "";
      if (id) void fetch(`/api/stations/${stationId}/source?sessionId=${encodeURIComponent(id)}`, { method: "DELETE" });
    }
    setBusy(false);
  }

  async function stop() {
    setBusy(true);
    const rec = recorder.current;
    recorder.current = null;
    if (rec && rec.state !== "inactive") rec.stop();
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
    const id = sessionId.current;
    sessionId.current = "";
    setLive(false);
    setNote("");
    if (id) {
      await fetch(`/api/stations/${stationId}/source?sessionId=${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => {});
    }
    setBusy(false);
  }

  const elapsed = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

  return (
    <div className="card p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="🎙️" />Go live from this browser</h2>
          <p className="mt-1 text-sm text-muted">
            Broadcast your microphone without installing an encoder — the panel publishes it to this
            station&rsquo;s mount. It takes over from the AutoDJ or any encoder already connected.
          </p>
        </div>
        <span className={`badge ${live ? "badge-live" : "badge-stopped"}`}>{live ? `on air · ${elapsed}` : "off air"}</span>
      </div>
      {error ? <Alert kind="error">{error}</Alert> : null}
      {note ? <Alert kind="ok">{note}</Alert> : null}
      <div className="mt-3 flex flex-wrap gap-2">
        {live ? (
          <button type="button" className="btn btn-danger !py-1.5 !text-sm" disabled={busy} onClick={() => void stop()}>
            Stop broadcast
          </button>
        ) : (
          <button type="button" className="btn btn-primary !py-1.5 !text-sm" disabled={busy} onClick={() => void start()}>
            {busy ? "Starting…" : "Go live"}
          </button>
        )}
        <span className="text-xs text-muted">
          Needs microphone permission and HTTPS. Audio is transcoded to MP3 at the station&rsquo;s bitrate.
        </span>
      </div>
    </div>
  );
}
