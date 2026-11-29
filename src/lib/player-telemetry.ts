/**
 * Listener-side playback telemetry (the client half).
 *
 * Every health signal the panel has is measured from the server: the engine
 * answers, the port is open, the stream proxies bytes. None of that can tell
 * whether audio actually reached a listener — a mobile connection that stalls
 * every 40 seconds looks perfectly healthy from inside the box. The player knows,
 * so it reports the four moments that matter: playback started, playback stalled,
 * a rebuffer completed, and an error.
 *
 * The same rules as tune-out (src/lib/player-session.ts): no identity, no
 * exception ever reaches playback, and `keepalive` so a report survives the page
 * being closed. Reports are throttled here rather than on the server so a flaky
 * connection cannot spend its bandwidth telling the panel it is flaky.
 */

export type PlayerTelemetryEvent = "start" | "stall" | "rebuffer" | "error";

export type PlayerTelemetryDetail = {
  /** Seconds from pressing play to first audio, for `start`. */
  secondsToAudio?: number;
  /** Selected bitrate, when a companion mount is in use. */
  bitrate?: number;
  /** `audio.error.code`, for `error`. */
  mediaError?: number;
};

/** Minimum gap between two reports of the same event for one station. */
const THROTTLE_MS: Record<PlayerTelemetryEvent, number> = {
  start: 60_000,
  stall: 30_000,
  rebuffer: 30_000,
  error: 30_000,
};

const lastSent = new Map<string, number>();

export function postTelemetry(stationId: string, event: PlayerTelemetryEvent, detail: PlayerTelemetryDetail = {}): void {
  try {
    const key = `${stationId}:${event}`;
    const now = Date.now();
    const previous = lastSent.get(key) ?? 0;
    if (now - previous < THROTTLE_MS[event]) return;
    lastSent.set(key, now);
    // Keep the payload tiny and typed: this route is public, and a browser can
    // send whatever it likes.
    const body = JSON.stringify({
      event,
      secondsToAudio:
        typeof detail.secondsToAudio === "number" && Number.isFinite(detail.secondsToAudio)
          ? Math.max(0, Math.min(600, Math.round(detail.secondsToAudio)))
          : undefined,
      bitrate: typeof detail.bitrate === "number" && Number.isFinite(detail.bitrate) ? Math.round(detail.bitrate) : undefined,
      mediaError: typeof detail.mediaError === "number" && Number.isFinite(detail.mediaError) ? Math.round(detail.mediaError) : undefined,
    });
    const url = `/api/stations/${stationId}/telemetry`;
    if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
      const blob = new Blob([body], { type: "application/json" });
      if (navigator.sendBeacon(url, blob)) return;
    }
    void fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true }).catch(
      () => {}
    );
  } catch {
    /* telemetry must never break playback */
  }
}
