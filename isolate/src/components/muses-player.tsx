"use client";

import Script from "next/script";
import { useEffect, useId, useRef, useState } from "react";
import { MUSES_SCRIPT_URL, type MusesSettings } from "@/lib/muses";

type MusesApi = {
  insert: (opts: Record<string, unknown>) => unknown;
};

declare global {
  interface Window {
    MRP?: MusesApi;
  }
}

export function MusesPlayer({
  streamUrl,
  title,
  settings,
  className,
}: {
  streamUrl: string;
  title: string;
  settings: MusesSettings;
  className?: string;
}) {
  // useId() is stable per mount and unique per component, so the instance
  // targets this container specifically rather than Muses' global default
  // (which would break with 2+ players on one page). React's id can contain
  // non-alphanumeric characters, so it is sanitised for use in the DOM.
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const instanceId = `muses-${uid}`;
  const elementId = `${instanceId}-el`;
  const inserted = useRef(false);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);

  // Insert once the script is available and our container is mounted.
  useEffect(() => {
    if (!loaded || !window.MRP || inserted.current) return;
    if (!document.getElementById(elementId)) return;
    inserted.current = true;
    // Deferred so a throw becomes an async state update rather than a
    // synchronous setState inside the effect body.
    Promise.resolve()
      .then(() =>
        window.MRP!.insert({
          elementId,
          id: instanceId,
          url: streamUrl,
          title,
          skin: settings.skin.id,
          width: settings.skin.width,
          height: settings.skin.height,
          volume: settings.volume,
          autoplay: settings.autoplay,
          forceHTML5: true,
          jsevents: true,
          buffering: 0,
          wmode: "transparent",
        })
      )
      .catch((err: Error) => {
        inserted.current = false;
        console.error("[muses] insert failed:", err.message);
        setFailed(true);
      });
  }, [loaded, elementId, instanceId, streamUrl, title, settings]);

  return (
    <div className={className}>
      <Script
        src={MUSES_SCRIPT_URL}
        strategy="afterInteractive"
        onLoad={() => setLoaded(true)}
        onError={() => setFailed(true)}
      />
      {/* Muses injects its own markup in here. */}
      <div id={elementId} style={{ width: settings.skin.width, height: settings.skin.height }}>
        {!loaded && !failed ? (
          <div
            className="flex items-center justify-center rounded-lg border border-edge text-xs text-muted"
            style={{ width: settings.skin.width, height: settings.skin.height }}
          >
            Loading player…
          </div>
        ) : null}
      </div>
      {failed ? (
        <p className="mt-2 text-xs text-muted">
          The Muses player could not be loaded. Your station still streams normally — this is only an
          extra player for your website.
        </p>
      ) : null}
    </div>
  );
}
