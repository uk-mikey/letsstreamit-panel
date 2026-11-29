/**
 * Station capacity — is this station already at its listener limit?
 *
 * `stations.max_listeners` is enforced by the engine, and historically the only
 * way a listener met it was a failed connection: the proxy opened a socket to a
 * full mount and the player showed "the stream is unavailable", which is the
 * same message as an engine that is not running at all. This module answers the
 * question before the proxy connects, so the player and the API can say "this
 * station is at its listener limit" instead.
 *
 * The count comes from the engine's own stats through `getNowPlaying`, which is
 * an HTTP call per station; a listener surge would turn every tune-in into one
 * more poll of the same endpoint, so the answer is cached for a few seconds. A
 * stale-by-five-seconds count is fine for a guard — the engine still enforces
 * the real limit — and it keeps the race between two listeners arriving at once
 * from mattering in the ordinary case.
 */
import { getNowPlaying } from "./nowplaying";
import type { StationRow } from "./types";

const CACHE_MS = 5_000;
/** How long a turned-away listener is told to wait before trying again. */
export const CAPACITY_RETRY_SECONDS = 30;

const cache = new Map<string, { at: number; listeners: number | null }>();

export type StationCapacity = {
  /** Live listener count, null when the engine could not be asked. */
  listeners: number | null;
  /** The station's configured limit. */
  max: number;
  /** True only when the engine answered and the limit is reached. */
  full: boolean;
  /** Seconds a turned-away listener should wait. */
  retryAfterSeconds: number;
};

export async function stationCapacity(st: StationRow): Promise<StationCapacity> {
  const max = Math.max(0, st.maxListeners ?? 0);
  const cached = cache.get(st.id);
  let listeners: number | null;
  if (cached && Date.now() - cached.at < CACHE_MS) {
    listeners = cached.listeners;
  } else {
    const now = await getNowPlaying(st);
    listeners = now.listeners;
    cache.set(st.id, { at: Date.now(), listeners });
    // A station that disappears should not leave an entry behind forever.
    if (cache.size > 500) {
      for (const [id, entry] of cache) if (Date.now() - entry.at > CACHE_MS * 12) cache.delete(id);
    }
  }
  return {
    listeners,
    max,
    // An engine that cannot be asked is not "full": refusing a listener on a
    // guess would turn a stats hiccup into an outage.
    full: max > 0 && typeof listeners === "number" && listeners >= max,
    retryAfterSeconds: CAPACITY_RETRY_SECONDS,
  };
}
