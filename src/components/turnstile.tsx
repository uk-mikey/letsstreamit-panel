"use client";

import { useEffect, useRef, useState } from "react";

type TurnstileApi = {
  render: (
    el: HTMLElement,
    opts: {
      sitekey: string;
      theme?: "auto" | "light" | "dark";
      callback?: (token: string) => void;
      "expired-callback"?: () => void;
      "error-callback"?: () => void;
    }
  ) => string;
  remove?: (widgetId: string) => void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const SCRIPT_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

let scriptPromise: Promise<TurnstileApi> | null = null;

/** Load Cloudflare's official widget script once per page. */
function loadScript(): Promise<TurnstileApi> {
  if (typeof window === "undefined") return Promise.reject(new Error("no window"));
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (scriptPromise) return scriptPromise;
  scriptPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[src^="${SCRIPT_SRC.split("?")[0]}"]`);
    const el = existing ?? document.createElement("script");
    if (!existing) {
      el.src = SCRIPT_SRC;
      el.async = true;
      el.defer = true;
      document.head.appendChild(el);
    }
    el.addEventListener("load", () => {
      if (window.turnstile) resolve(window.turnstile);
      else reject(new Error("turnstile loaded without an API"));
    });
    el.addEventListener("error", () => {
      scriptPromise = null;
      reject(new Error("could not load the Turnstile script"));
    });
  });
  return scriptPromise;
}

export function TurnstileWidget({
  siteKey,
  onToken,
  resetSignal,
}: {
  siteKey: string;
  onToken: (token: string | null) => void;
  /** Bump this to clear the widget (e.g. after a failed submit). */
  resetSignal?: number;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const onTokenRef = useRef(onToken);
  const [failed, setFailed] = useState(false);

  // Keep the callback fresh without re-rendering the widget on every parent
  // render. Refs must not be written during render, so this is an effect.
  useEffect(() => {
    onTokenRef.current = onToken;
  }, [onToken]);

  useEffect(() => {
    if (!siteKey || !containerRef.current) return;
    let cancelled = false;
    const container = containerRef.current;

    loadScript()
      .then((api) => {
        if (cancelled || !containerRef.current) return;
        // Never render twice into the same node (React strict mode remounts).
        container.innerHTML = "";
        api.render(container, {
          sitekey: siteKey,
          theme: "auto",
          callback: (token) => {
            setFailed(false);
            onTokenRef.current(token);
          },
          "expired-callback": () => onTokenRef.current(null),
          "error-callback": () => {
            setFailed(true);
            onTokenRef.current(null);
          },
        });
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });

    return () => {
      cancelled = true;
      container.innerHTML = "";
    };
    // resetSignal is intentionally a dependency: it is how the parent asks
    // for a fresh challenge after a failed attempt.
  }, [siteKey, resetSignal]);

  return (
    <div className="space-y-1.5">
      <div ref={containerRef} className="min-h-[65px]" />
      {failed ? (
        <p className="text-xs text-[#ff8a80]">
          The anti-bot check could not load. Check your connection and try again.
        </p>
      ) : null}
    </div>
  );
}
