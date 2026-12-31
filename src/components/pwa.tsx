"use client";

import { useEffect } from "react";

/**
 * PWA setup (feature 7) — registers the service worker everywhere, and on a
 * station page keeps the OS media session (lock screen / notification shade)
 * in sync with what's actually playing.
 */
export function PwaSetup({
  stationId,
  stationName,
}: {
  stationId?: string;
  stationName?: string;
}) {
  useEffect(() => {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    // Registration is best-effort: the app works fine without a SW. Scope "/"
    // is what lets the worker answer /dashboard navigations for the offline
    // snapshot in public/sw.js.
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {});
  }, []);

  useEffect(() => {
    if (!stationId || typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
    let alive = true;

    const sync = async () => {
      try {
        const res = await fetch(`/api/v1/stations/${stationId}`, { cache: "no-store" });
        if (!res.ok) return;
        const data = (await res.json()) as { nowplaying?: { title?: string | null } };
        if (!alive) return;
        const title = data.nowplaying?.title || stationName || "Live radio";
        navigator.mediaSession.metadata = new MediaMetadata({
          title,
          artist: stationName || "",
          album: stationName || "LetsStreamIt",
        });
        navigator.mediaSession.playbackState = "playing";
      } catch {
        /* offline or engine down — keep the previous metadata */
      }
    };

    void sync();
    const timer = setInterval(sync, 20_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [stationId, stationName]);

  return null;
}
