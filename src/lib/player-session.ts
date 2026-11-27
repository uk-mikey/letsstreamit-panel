/**
 * The listener-side half of tune-out analytics (src/lib/tune-out.ts).
 *
 * A session starts when audio actually plays, pauses its clock while the
 * listener is paused, remembers which track it was on and for how long, and
 * produces one report when it ends. Kept out of the player component so the
 * arithmetic can be checked without a browser (scripts/verify-insights.ts) —
 * a session that reports the wrong length would quietly corrupt the one number
 * the analytic exists for.
 */

export type SessionEnd = {
  sessionKey: string;
  seconds: number;
  trackTitle: string;
  trackArtist: string;
  trackOffsetSecs: number;
  reason: string;
  startedAt: string;
};

/** A random, URL-safe key: the server accepts 8–64 of [A-Za-z0-9_-]. */
export function newSessionKey(): string {
  try {
    return crypto.randomUUID().replace(/-/g, "");
  } catch {
    return Array.from({ length: 24 }, () => Math.floor(Math.random() * 36).toString(36)).join("");
  }
}

export class ListenerSession {
  private startedAt: number;
  private pausedAt: number | null = null;
  private pausedMs = 0;
  private title = "";
  private artist = "";
  private titleSince: number;

  constructor(readonly key: string, now = Date.now()) {
    this.startedAt = now;
    this.titleSince = now;
  }

  /** Audio started playing again (or for the first time). */
  play(now = Date.now()): void {
    if (this.pausedAt !== null) {
      this.pausedMs += Math.max(0, now - this.pausedAt);
      this.pausedAt = null;
    }
  }

  /** Paused. Repeated calls do not restart the paused clock. */
  pause(now = Date.now()): void {
    if (this.pausedAt === null) this.pausedAt = now;
  }

  /** What the station says is on air now; a change resets the track clock. */
  track(title: string | null, artist: string, now = Date.now()): void {
    const next = (title ?? "").trim().slice(0, 200);
    if (next !== this.title) {
      this.title = next;
      this.artist = artist.trim().slice(0, 200);
      this.titleSince = now;
    }
  }

  /**
   * Seconds of audio played so far, excluding paused time. Never negative, never
   * more than the wall clock allows.
   */
  listened(now = Date.now()): number {
    const paused = this.pausedMs + (this.pausedAt === null ? 0 : Math.max(0, now - this.pausedAt));
    return Math.max(0, Math.round((now - this.startedAt - paused) / 1000));
  }

  /**
   * End the session and produce the report. Returns null when there is nothing
   * worth recording — a listener who pressed play and closed the tab two seconds
   * later is noise, not a tune-out.
   */
  end(reason: string, now = Date.now()): SessionEnd | null {
    const seconds = this.listened(now);
    if (seconds < 5) return null;
    // Wall time since the track changed. Paused time inside the track is not
    // subtracted: at worst the offset is a few seconds long, and clamping it to
    // the session length below keeps it honest.
    const offset = this.title ? Math.round((now - this.titleSince) / 1000) : 0;
    return {
      sessionKey: this.key,
      seconds,
      trackTitle: this.title,
      trackArtist: this.artist,
      // How far into the current track the listener was; clamped to the session
      // so a clock change cannot report an offset longer than the listen.
      trackOffsetSecs: Math.max(0, Math.min(Math.round(offset), seconds)),
      reason,
      startedAt: new Date(this.startedAt).toISOString(),
    };
  }
}

/**
 * Send one report. `keepalive` lets it finish after the page is being unloaded,
 * which is exactly when most sessions end; failures are ignored because a
 * listener must never see an error from analytics.
 */
export function postTuneOut(stationId: string, end: SessionEnd): void {
  try {
    const body = JSON.stringify(end);
    if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
      const blob = new Blob([body], { type: "application/json" });
      if (navigator.sendBeacon(`/api/stations/${stationId}/tune-out`, blob)) return;
    }
    void fetch(`/api/stations/${stationId}/tune-out`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      keepalive: true,
    }).catch(() => {});
  } catch {
    /* analytics must never break playback */
  }
}
