"use client";

import { useEffect, useRef, useState } from "react";

type Vote = "like" | "skip" | "dislike";

const POLL_MS = 15_000;

const CHOICES: { vote: Vote; icon: string; label: string }[] = [
  { vote: "like", icon: "👍", label: "Like" },
  { vote: "skip", icon: "⏭", label: "Skip" },
  { vote: "dislike", icon: "👎", label: "Dislike" },
];

const NOTES: Record<Vote, string> = {
  like: "Thanks — liked tracks move up the rotation.",
  skip: "Noted — skipped tracks play less often.",
  dislike: "Noted — the AutoDJ will avoid this track.",
};

function storageKey(stationId: string): string {
  return `lsi-track-feedback:${stationId}`;
}

/**
 * "Rate this track" — like, skip or dislike the song on air.
 *
 * The three buttons are the listener's half of rotation feedback
 * (src/lib/track-feedback.ts): the AutoDJ moves liked tracks up the planned
 * order and skipped or disliked ones down. Seeded from the server and then
 * polled on the same 15s beat as the player, so the buttons always refer to
 * the track the listener is hearing; a new track clears the highlighted
 * choice.
 *
 * The choice is remembered in `sessionStorage` only, for this browser tab, so
 * a reload keeps the button lit for the same track. The real record is the
 * server's one vote per listener per track.
 */
export function TrackFeedback({
  stationId,
  initialTitle = null,
  className = "",
}: {
  stationId: string;
  initialTitle?: string | null;
  className?: string;
}) {
  const [title, setTitle] = useState<string | null>(initialTitle);
  const [vote, setVote] = useState<Vote | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const titleRef = useRef<string | null>(initialTitle);

  // Restore the saved choice for the track this tab was showing.
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(storageKey(stationId));
      if (!raw) return;
      const saved = JSON.parse(raw) as { title?: string | null; vote?: Vote | null };
      if (saved.title && saved.vote && saved.title === titleRef.current) {
        setVote(saved.vote);
        setNote(NOTES[saved.vote] ?? null);
      }
    } catch {
      /* private mode or a corrupt value — start clean */
    }
  }, [stationId]);

  useEffect(() => {
    let alive = true;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;

    const tick = async () => {
      try {
        const res = await fetch(`/api/stations/${stationId}/public`, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (res.ok) {
          const data = (await res.json()) as {
            nowPlaying?: { title?: string | null; online?: boolean; sourceConnected?: boolean | null };
          };
          const np = data.nowPlaying;
          const onAir = Boolean(np?.online) && np?.sourceConnected !== false;
          const next = onAir && np?.title ? np.title : null;
          if (alive && next !== titleRef.current) {
            titleRef.current = next;
            setTitle(next);
            setVote(null);
            setNote(null);
            try {
              if (next) {
                sessionStorage.setItem(
                  storageKey(stationId),
                  JSON.stringify({ title: next, vote: null })
                );
              } else {
                sessionStorage.removeItem(storageKey(stationId));
              }
            } catch {
              /* storage is optional */
            }
          }
        }
      } catch {
        /* offline poll — keep the last known state */
      } finally {
        if (alive) timer = setTimeout(tick, POLL_MS);
      }
    };
    void tick();
    return () => {
      alive = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [stationId]);

  async function send(choice: Vote) {
    if (!title || busy) return;
    setBusy(true);
    setNote(null);
    try {
      const res = await fetch(`/api/stations/${stationId}/feedback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ vote: choice }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setNote(data.error || "Could not save your vote.");
        return;
      }
      setVote(choice);
      setNote(NOTES[choice]);
      try {
        sessionStorage.setItem(
          storageKey(stationId),
          JSON.stringify({ title, vote: choice })
        );
      } catch {
        /* storage is optional */
      }
    } catch {
      setNote("Network error — try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className={`rounded-2xl border border-edge bg-panel/70 p-5 text-left backdrop-blur-md ${className}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-sm font-bold uppercase tracking-wider text-muted">Rate this track</h2>
          <div className="mt-2 min-w-0">
            {title ? (
              <div className="truncate text-lg font-bold">{title}</div>
            ) : (
              <p className="text-sm text-muted">Feedback opens while a track is playing.</p>
            )}
          </div>
        </div>
        <div
          className="flex flex-wrap items-center gap-1.5"
          role="group"
          aria-label="Rate the track on air"
        >
          {CHOICES.map((choice) => (
            <button
              key={choice.vote}
              type="button"
              onClick={() => void send(choice.vote)}
              disabled={!title || busy}
              aria-pressed={vote === choice.vote}
              className={`btn ${vote === choice.vote ? "btn-primary" : "btn-ghost"} !px-3 !py-1.5 !text-sm`}
            >
              <span aria-hidden>{choice.icon}</span> {choice.label}
            </button>
          ))}
        </div>
      </div>
      {note ? (
        <p className="mt-3 text-sm text-muted" aria-live="polite">
          {note}
        </p>
      ) : null}
      <p className="mt-3 text-xs text-muted">
        Your vote steers the AutoDJ rotation. You can change it while the track plays. Votes are
        anonymous.
      </p>
    </div>
  );
}
