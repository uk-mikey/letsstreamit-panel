"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

type Track = { trackKey: string; title: string; artist: string };

/** What the server rendered — see `hypeSnapshot` in src/lib/reactions.ts. */
export type HypeInitial = {
  track: Track | null;
  count: number;
  hyped: boolean;
  signedIn: boolean;
  total: number;
  listeners: number;
  windowDays: number;
};

type Payload = Omit<HypeInitial, "signedIn"> & { signedIn?: boolean };

const POLL_MS = 15_000;

/**
 * "Hype" the track that is on air right now.
 *
 * Seeded from the server (the page already knows the current track) and then
 * polled on the same 15s beat the now-playing ticker uses, so the button always
 * refers to the song the listener is actually hearing. A hype is stored against
 * the *track*, not against "whatever is playing", which is what makes the chart
 * meaningful once the song has ended.
 *
 * The same component serves the station landing page and the charts page; the
 * panel it sits in is themed by its parent.
 */
export function TrackHype({
  stationId,
  slug,
  initial,
  className = "",
}: {
  stationId: string;
  slug: string;
  initial: HypeInitial;
  className?: string;
}) {
  const [track, setTrack] = useState<Track | null>(initial.track);
  const [count, setCount] = useState(initial.count);
  const [hyped, setHyped] = useState(initial.hyped);
  const [total, setTotal] = useState(initial.total);
  const [listeners, setListeners] = useState(initial.listeners);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const signedIn = initial.signedIn;
  const days = initial.windowDays;

  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const r = await fetch(`/api/stations/${stationId}/reactions?days=7&limit=3`, {
          cache: "no-store",
        });
        if (!r.ok || !alive) return;
        const d = (await r.json()) as Payload;
        if (!alive) return;
        setTrack(d.track);
        setCount(d.count);
        setHyped(d.hyped);
        setTotal(d.total ?? 0);
        setListeners(d.listeners ?? 0);
      } catch {
        /* offline poll — keep the last known state */
      }
    };
    const timer = setInterval(tick, POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [stationId]);

  async function toggle() {
    if (!track || busy) return;
    const next = !hyped;
    const before = { hyped, count, total };
    setBusy(true);
    setNote(null);
    // Optimistic: the tap should feel instant even on a slow connection. Every
    // failure path below puts the previous numbers back.
    setHyped(next);
    setCount((c) => Math.max(0, c + (next ? 1 : -1)));
    try {
      const r = await fetch(`/api/stations/${stationId}/reactions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: track.title, artist: track.artist, on: next }),
      });
      const d = (await r.json()) as { hyped?: boolean; count?: number; error?: string };
      if (!r.ok) {
        setHyped(before.hyped);
        setCount(before.count);
        setTotal(before.total);
        setNote(d.error || "Could not save that hype.");
      } else {
        setHyped(Boolean(d.hyped));
        setCount(d.count ?? before.count);
        setTotal((t) => Math.max(0, t + (next ? 1 : -1)));
      }
    } catch {
      setHyped(before.hyped);
      setCount(before.count);
      setTotal(before.total);
      setNote("Network error — try again.");
    }
    setBusy(false);
  }

  const returnTo = encodeURIComponent(`/s/${slug}`);
  const windowLabel = days === 1 ? "24 hours" : `${days} days`;

  return (
    <div className={`rounded-2xl border border-edge bg-panel/70 p-5 text-left backdrop-blur-md ${className}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-sm font-bold uppercase tracking-wider text-muted">Hype this track</h2>
          <div className="mt-2 min-w-0">
            {track ? (
              <>
                <div className="truncate text-lg font-bold">{track.title}</div>
                {track.artist ? <div className="truncate text-sm text-muted">{track.artist}</div> : null}
              </>
            ) : (
              <p className="text-sm text-muted">
                Nothing on air right now — hype the next song you hear.
              </p>
            )}
          </div>
        </div>

        <div className="flex flex-col items-end gap-1">
          {signedIn ? (
            <button
              type="button"
              onClick={toggle}
              disabled={!track || busy}
              aria-pressed={hyped}
              className={`btn ${hyped ? "btn-primary" : "btn-ghost"} !px-4`}
            >
              <span aria-hidden>{hyped ? "♥" : "♡"}</span> {hyped ? "Hyped" : "Hype"}{" "}
              {count > 0 ? <span className="tabular-nums">{count}</span> : null}
            </button>
          ) : (
            <Link href={`/auth/sign-in?returnTo=${returnTo}`} className="btn btn-ghost !px-4">
              <span aria-hidden>♡</span> Sign in to hype
            </Link>
          )}
          <span className="text-[11px] uppercase tracking-wider text-muted" aria-live="polite">
            {count === 1 ? "1 listener" : `${count} listeners`} on this track
          </span>
        </div>
      </div>

      {note ? <p className="mt-3 text-sm text-muted">{note}</p> : null}

      {total > 0 ? (
        <p className="mt-3 border-t border-edge pt-3 text-xs text-muted">
          {total} {total === 1 ? "hype" : "hypes"} from {listeners}{" "}
          {listeners === 1 ? "listener" : "listeners"} in the last {windowLabel}.
        </p>
      ) : null}
    </div>
  );
}
