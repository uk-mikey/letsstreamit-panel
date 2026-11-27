"use client";

import { useEffect } from "react";

type Props = {
  /** Chatwoot base URL, e.g. https://chat.example.com */
  baseUrl: string;
  /** Public website token from the Chatwoot inbox settings. */
  websiteToken: string;
  /** Optional context passed to the inbox as custom attributes. */
  stationName?: string;
};

/**
 * Support inbox widget (feature 6).
 *
 * Loads Chatwoot's own SDK from the configured instance — nothing is bundled and
 * nothing loads at all when the integration is unconfigured, which is the case
 * for every fresh self-hosted install.
 */
export function SupportWidget({ baseUrl, websiteToken, stationName }: Props) {
  useEffect(() => {
    type ChatwootGlobal = {
      chatwootSDK?: { run: (o: { websiteToken: string; baseUrl: string }) => void };
      $chatwoot?: { setCustomAttributes: (a: Record<string, unknown>) => void };
    };
    const w = window as unknown as ChatwootGlobal;

    const boot = () => w.chatwootSDK?.run({ websiteToken, baseUrl });
    const scriptId = "chatwoot-widget";

    if (!document.getElementById(scriptId)) {
      const script = document.createElement("script");
      script.id = scriptId;
      script.src = `${baseUrl.replace(/\/+$/, "")}/packs/js/sdk.js`;
      script.async = true;
      script.defer = true;
      script.onload = () => {
        boot();
        if (stationName) {
          // Custom attributes let the inbox filter by station.
          window.setTimeout(
            () => w.$chatwoot?.setCustomAttributes({ station: stationName, source: "letsstreamit" }),
            400
          );
        }
      };
      document.body.appendChild(script);
    } else {
      boot();
    }
  }, [baseUrl, websiteToken, stationName]);

  return null;
}
