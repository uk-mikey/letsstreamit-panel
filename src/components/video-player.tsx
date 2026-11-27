"use client";

import { useEffect, useRef, useState } from "react";
import Hls from "hls.js";

type Props = {
  stationId: string;
  accent: string;
  initialLive?: boolean;
  compact?: boolean;
  className?: string;
};

/** True when this browser can play HLS natively or through hls.js. */
function canPlayHls(): boolean {
  if (typeof document === "undefined") return true;
  if (document.createElement("video").canPlayType("application/vnd.apple.mpegurl")) return true;
  return Hls.isSupported();
}

/**
 * Live video player.
 *
 * Playback runs through the panel's own HLS proxy, so the manifest is
 * same-origin HTTPS and works behind nginx/TLS without extra ports. Safari
 * plays HLS natively; every other browser uses hls.js.
 */
export function VideoPlayer({
  stationId,
  accent,
  initialLive = false,
  compact = false,
  className = "",
}: Props) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const [live, setLive] = useState(initialLive);
  const [muted, setMuted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);

  // Poll the public station API so the "offline" state is honest when the DJ
  // stops publishing — the HLS manifest 404s in that case.
  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const res = await fetch(`/api/stations/${stationId}/public`, { cache: "no-store" });
        if (!res.ok) return;
        const data = await res.json();
        if (!alive) return;
        const isLive = !!data.video?.live;
        if (isLive && !canPlayHls()) {
          setError("This browser cannot play HLS video.");
          return;
        }
        setLive(isLive);
      } catch {
        /* transient */
      }
    };
    const iv = setInterval(tick, 15_000);
    return () => {
      alive = false;
      clearInterval(iv);
    };
  }, [stationId]);

  // Attach the stream only while the station reports live, and tear it down
  // when it goes offline so the player stops retrying a dead manifest.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const src = `/api/stations/${stationId}/video?file=index.m3u8`;

    const destroy = () => {
      hlsRef.current?.destroy();
      hlsRef.current = null;
    };

    if (!live) {
      destroy();
      video.removeAttribute("src");
      video.load();
      return;
    }

    if (video.canPlayType("application/vnd.apple.mpegurl")) {
      video.src = src; // native HLS (Safari / iOS)
    } else if (Hls.isSupported()) {
      const hls = new Hls({ lowLatencyMode: true, liveSyncDurationCount: 2 });
      hlsRef.current = hls;
      hls.on(Hls.Events.ERROR, (_evt, data) => {
        if (!data.fatal) return;
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) hls.startLoad();
        else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) hls.recoverMediaError();
        else {
          setError("The live video feed dropped.");
          setLive(false);
          destroy();
        }
      });
      hls.loadSource(src);
      hls.attachMedia(video);
    }

    return destroy;
  }, [live, stationId]);

  // Playback state is read back from the media element rather than mirrored by
  // the attach effect, so going offline never needs a synchronous setState.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const onPlaying = () => setPlaying(true);
    const onStop = () => setPlaying(false);
    const onError = () => {
      setPlaying(false);
      setLive(false);
    };
    video.addEventListener("playing", onPlaying);
    video.addEventListener("pause", onStop);
    video.addEventListener("emptied", onStop);
    video.addEventListener("error", onError);
    return () => {
      video.removeEventListener("playing", onPlaying);
      video.removeEventListener("pause", onStop);
      video.removeEventListener("emptied", onStop);
      video.removeEventListener("error", onError);
    };
  }, []);

  // Browsers block autoplay with sound; start muted and let the viewer unmute.
  useEffect(() => {
    const video = videoRef.current;
    if (video) video.muted = muted;
  }, [muted]);

  return (
    <div className={`relative w-full overflow-hidden rounded-2xl bg-black ${className}`}>
      <div className="relative w-full" style={{ paddingTop: "56.25%" }}>
        <video
          ref={videoRef}
          playsInline
          muted={muted}
          controls
          className="absolute inset-0 h-full w-full bg-black object-contain"
        />
      </div>

      <div className="pointer-events-none absolute left-3 top-3 flex items-center gap-2">
        <span
          className="inline-flex items-center gap-1.5 rounded-full bg-black/60 px-2.5 py-1 text-[11px] font-bold uppercase tracking-widest backdrop-blur"
          style={{ color: live ? accent : "#9ca3af" }}
        >
          <span
            className={`inline-block h-2 w-2 rounded-full ${live ? "animate-pulse" : ""}`}
            style={{ backgroundColor: live ? accent : "#6b7280" }}
          />
          {live ? (playing ? "On air" : "Live") : "Offline"}
        </span>
      </div>

      {!compact && live ? (
        <button
          type="button"
          onClick={() => setMuted((m) => !m)}
          className="absolute right-3 top-3 rounded-full bg-black/60 px-3 py-1 text-[11px] font-bold uppercase tracking-widest text-white/90 backdrop-blur hover:bg-black/80"
        >
          {muted ? "Unmute" : "Mute"}
        </button>
      ) : null}

      {error ? (
        <p className="absolute inset-x-0 bottom-0 bg-black/70 px-3 py-2 text-center text-xs text-[#ff8a80]">
          {error}
        </p>
      ) : null}
    </div>
  );
}
