"use client";

import { useState } from "react";
import { Alert } from "@/components/ui";

export type PublicTier = {
  id: string;
  name: string;
  priceCents: number;
  interval: string;
  perks: string;
};

/**
 * Listener memberships (feature 1) — pick a tier and go to Stripe Checkout.
 * Signed-out visitors are sent to sign in first, coming straight back.
 */
export function JoinMembership({
  stationId,
  stationSlug,
  tiers,
  signedIn,
  isMember,
  configured,
}: {
  stationId: string;
  stationSlug: string;
  tiers: PublicTier[];
  signedIn: boolean;
  isMember: boolean;
  configured: boolean;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (tiers.length === 0) return null;
  if (isMember) {
    return (
      <div className="card p-6">
        <Alert kind="ok">You&apos;re a member — thank you for supporting the station.</Alert>
      </div>
    );
  }
  if (!configured) {
    return (
      <div className="card p-6">
        <h2 className="font-bold">Memberships</h2>
        <p className="mt-2 text-sm text-muted">
          This station offers memberships but the server has no payment keys configured yet.
        </p>
      </div>
    );
  }

  async function join(tierId: string) {
    setBusy(tierId);
    setError(null);
    try {
      const res = await fetch(`/api/stations/${stationId}/membership`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "join", tierId }),
      });
      const data = (await res.json()) as { url?: string; error?: string };
      if (res.status === 401) {
        window.location.assign(`/auth/sign-in?next=/s/${stationSlug}/now-playing`);
        return;
      }
      if (!res.ok || !data.url) setError(data.error || "Could not start checkout.");
      else window.location.assign(data.url);
    } catch {
      setError("Network error — try again.");
    }
    setBusy(null);
  }

  return (
    <div className="card p-6">
      <h2 className="font-bold">Become a member</h2>
      <p className="mt-1 text-sm text-muted">
        Members keep the station on air — and unlock the subscriber-only stream when it&apos;s locked.
      </p>
      {error ? <div className="mt-3"><Alert>{error}</Alert></div> : null}
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        {tiers.map((t) => (
          <div key={t.id} className="rounded-xl border border-edge bg-panel/40 p-4">
            <div className="font-bold">{t.name}</div>
            <div className="mt-1 text-2xl font-extrabold">
              ${(t.priceCents / 100).toFixed(2)}
              <span className="text-sm font-semibold text-muted">/{t.interval}</span>
            </div>
            {t.perks ? <p className="mt-2 text-sm text-muted">{t.perks}</p> : null}
            <button
              className="btn btn-primary mt-3 w-full"
              onClick={() => join(t.id)}
              disabled={busy !== null}
            >
              {busy === t.id ? "Opening checkout…" : signedIn ? "Join" : "Sign in & join"}
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Station + artist follows (feature 10) and show reminders (feature 2). */
export function FollowControls({
  stationId,
  stationSlug,
  artist,
  signedIn,
  followingStation,
  followingArtist,
}: {
  stationId: string;
  stationSlug: string;
  artist: string | null;
  signedIn: boolean;
  followingStation: boolean;
  followingArtist: boolean;
}) {
  const [station, setStation] = useState(followingStation);
  const [artistOn, setArtistOn] = useState(followingArtist);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function toggle(kind: "station" | "artist") {
    if (!signedIn) {
      window.location.assign(`/auth/sign-in?next=/s/${stationSlug}/now-playing`);
      return;
    }
    setBusy(true);
    setError(null);
    const on = kind === "station" ? !station : !artistOn;
    try {
      const res = await fetch("/api/follows", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          kind === "station" ? { kind, stationId, on } : { kind, artist, on }
        ),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) setError(data.error || "Could not update your follows.");
      else if (kind === "station") setStation(on);
      else setArtistOn(on);
    } catch {
      setError("Network error — try again.");
    }
    setBusy(false);
  }

  return (
    <div className="card p-5">
      <div className="text-xs font-semibold uppercase tracking-wide text-muted">Stay in the loop</div>
      {error ? <div className="mt-2"><Alert>{error}</Alert></div> : null}
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          className={`btn ${station ? "btn-primary" : "btn-ghost"} !py-1.5 !text-sm`}
          onClick={() => toggle("station")}
          disabled={busy}
          aria-pressed={station}
        >
          {station ? "★ Reminders on" : "☆ Remind me of shows"}
        </button>
        {artist ? (
          <button
            className={`btn ${artistOn ? "btn-primary" : "btn-ghost"} !py-1.5 !text-sm`}
            onClick={() => toggle("artist")}
            disabled={busy}
            aria-pressed={artistOn}
          >
            {artistOn ? `★ Following ${artist}` : `☆ Follow ${artist}`}
          </button>
        ) : null}
      </div>
      <p className="mt-2 text-xs text-muted">
        Notifications need an account — we&apos;ll ask you to sign in if you&apos;re not.
      </p>
    </div>
  );
}
