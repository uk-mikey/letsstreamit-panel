"use client";

import { useEffect, useState } from "react";
import { CopyButton, Field } from "@/components/ui";
import {
  BADGE_SIZES,
  type BadgeSize,
  type BadgeStyle,
} from "@/lib/track-badge";

/** HTML-escape a value used inside the snippet's attribute text. */
function attr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * The now-playing badge card on the Landing page & branding tab.
 *
 * Shows a live preview of the badge this station serves, lets the owner pick
 * the look, and hands over a ready-made snippet for a website or a README. The
 * preview refreshes every 30 seconds on its own — the same cache window the
 * badge route uses — so it follows the track without reloading the page.
 */
export function TrackBadgeCard({
  stationId,
  stationName,
  origin,
  slug,
}: {
  stationId: string;
  stationName: string;
  /** Public origin of this panel, e.g. https://radio.example.com */
  origin: string;
  slug: string | null;
}) {
  const [style, setStyle] = useState<BadgeStyle>("dark");
  const [size, setSize] = useState<BadgeSize>("full");
  const [label, setLabel] = useState(true);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    const timer = setInterval(() => setRefresh((n) => n + 1), 30_000);
    return () => clearInterval(timer);
  }, []);

  const query = new URLSearchParams();
  query.set("style", style);
  if (size === "compact") query.set("size", "compact");
  if (!label) query.set("label", "0");

  // Preview stays on this page's own origin: the browser is already on the panel.
  const previewSrc = `/api/stations/${stationId}/now-playing-badge?${query.toString()}&t=${refresh}`;

  // The snippet points at the public origin, so it keeps working when pasted
  // somewhere else and can use the slug form in case the panel's id changes.
  const publicQuery = new URLSearchParams(query);
  const badgeUrl = `${origin}/api/stations/${stationId}/now-playing-badge?${publicQuery.toString()}`;
  const stationUrl = slug ? `${origin}/s/${slug}` : `${origin}/`;
  const alt = `Now playing on ${stationName}`;
  const { width, height } = BADGE_SIZES[size];

  const htmlCode = `<a href="${attr(stationUrl)}" target="_blank" rel="noopener"><img src="${attr(badgeUrl)}" alt="${attr(alt)}" width="${width}" height="${height}" /></a>`;
  const markdownCode = `[![${alt.replace(/[[\]]/g, "")}](${badgeUrl})](${stationUrl})`;

  return (
    <section className="space-y-4" aria-label="Now-playing badge">
      <div>
        <h3 className="text-lg font-bold">Now-playing badge</h3>
        <p className="mt-1 text-sm text-muted">
          A small image for forums, signatures and README files. It shows the live track, or
          &ldquo;On air&rdquo; / &ldquo;Offline&rdquo; when there is none. It refreshes every 30 seconds,
          and the link takes visitors back to your station.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-edge bg-raised p-4">
        {/* eslint-disable-next-line @next/next/no-img-element -- SVG badge preview, same as a forum embed */}
        <img
          key={previewSrc}
          src={previewSrc}
          alt={`Now-playing badge preview for ${stationName}`}
          width={width}
          height={height}
          className="max-w-full"
        />
        <button
          type="button"
          className="btn btn-ghost !py-1.5 !text-xs"
          onClick={() => setRefresh((n) => n + 1)}
        >
          Refresh preview
        </button>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Style">
          <select
            className="input w-full"
            value={style}
            onChange={(e) => setStyle(e.target.value === "light" ? "light" : "dark")}
          >
            <option value="dark">Dark</option>
            <option value="light">Light</option>
          </select>
        </Field>
        <Field label="Size">
          <select
            className="input w-full"
            value={size}
            onChange={(e) => setSize(e.target.value === "compact" ? "compact" : "full")}
          >
            <option value="full">Full (title and artist)</option>
            <option value="compact">Compact (one line)</option>
          </select>
        </Field>
        <Field label="Station name" hint={size === "compact" ? "Compact has no name row." : undefined}>
          <select
            className="input w-full"
            value={label ? "1" : "0"}
            disabled={size === "compact"}
            onChange={(e) => setLabel(e.target.value === "1")}
          >
            <option value="1">Show</option>
            <option value="0">Hide</option>
          </select>
        </Field>
      </div>

      <div className="space-y-3">
        <div className="rounded-lg border border-edge bg-raised p-4">
          <div className="flex items-center justify-between gap-3">
            <div className="text-sm font-semibold">HTML code</div>
            <CopyButton value={htmlCode} label="Copy code" />
          </div>
          <code className="mt-2 block break-all font-mono text-xs text-muted">{htmlCode}</code>
        </div>
        <div className="rounded-lg border border-edge bg-raised p-4">
          <div className="flex items-center justify-between gap-3">
            <div className="text-sm font-semibold">Markdown (README files)</div>
            <CopyButton value={markdownCode} label="Copy code" />
          </div>
          <code className="mt-2 block break-all font-mono text-xs text-muted">{markdownCode}</code>
        </div>
      </div>

      <p className="text-xs text-muted">
        Anyone with the badge URL can see the track title and artist, the same as on your public
        page. Tone and artist name come from what the station reports.
      </p>
    </section>
  );
}
