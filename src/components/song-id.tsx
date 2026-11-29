"use client";

import { useEffect, useState } from "react";

/**
 * Song recognition card ("what is playing?") — shown on every station page.
 *
 * The station's own metadata can be wrong or missing, so this asks the audio
 * itself: the button makes the server sample a few seconds of the station's
 * stream and look it up with Shazam (or AudD). Everything is server-side — the
 * browser never needs a microphone, so it works for every listener.
 *
 * The card paints from `GET /api/stations/[id]/shazam` (a cached answer, no
 * provider call) and only spends an API call when the listener presses
 * Identify. It hides itself when recognition is not configured, except for an
 * owner/admin, who gets a pointer to where the key goes.
 */

type RecognitionResult = {
  provider: "soundhound" | "shazam" | "audd";
  artist: string | null;
  title: string;
  album: string | null;
  genre: string | null;
  releaseDate: string | null;
  label: string | null;
  artwork: string | null;
  url: string | null;
  appleMusicUrl: string | null;
  spotifyUrl: string | null;
  recognizedAt: number;
  sampleSeconds: number;
};

type Payload = {
  configured?: boolean;
  provider?: "soundhound" | "shazam" | "audd" | null;
  status?: string;
  result?: RecognitionResult | null;
  error?: string | null;
  retryAfterSeconds?: number | null;
  sampleSeconds?: number;
  onAir?: string | null;
};

function providerName(provider: string | null | undefined): string {
  if (provider === "soundhound") return "SoundHound";
  if (provider === "audd") return "AudD";
  return "Shazam";
}

export function SongIdCard({
  stationId,
  accent = "#ff6a1a",
  dark = false,
  className = "",
  canConfigure = false,
}: {
  stationId: string;
  accent?: string;
  dark?: boolean;
  className?: string;
  /** Owner/admin — the only viewer who is told how to switch recognition on. */
  canConfigure?: boolean;
}) {
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [provider, setProvider] = useState<"soundhound" | "shazam" | "audd" | null>(null);
  const [result, setResult] = useState<RecognitionResult | null>(null);
  const [onAir, setOnAir] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await fetch(`/api/stations/${stationId}/shazam`, { cache: "no-store" });
        if (!res.ok) return;
        const data = (await res.json()) as Payload;
        if (!alive) return;
        setConfigured(Boolean(data.configured));
        setProvider(data.provider ?? null);
        if (data.result) setResult(data.result);
        if (data.onAir) setOnAir(data.onAir);
      } catch {
        /* keep the card hidden rather than wrong */
      }
    })();
    return () => {
      alive = false;
    };
  }, [stationId]);

  async function identify() {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const res = await fetch(`/api/stations/${stationId}/shazam`, { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as Payload;
      setConfigured(Boolean(data.configured));
      if (data.provider) setProvider(data.provider);
      setOnAir(data.onAir ?? null);
      if (!res.ok) {
        if (res.status === 429) {
          setNote(
            data.error ||
              `Just checked — try again in ${data.retryAfterSeconds ?? 15}s.`
          );
        } else {
          setError(data.error || `Recognition failed (HTTP ${res.status}).`);
        }
      } else if (data.status === "matched" && data.result) {
        setResult(data.result);
      } else {
        setResult(null);
        setNote("Nothing recognised in that sample — try again when the next track starts.");
      }
    } catch {
      setError("Network error — the recognition request did not go through.");
    }
    setBusy(false);
  }

  if (configured === null) return null;
  if (!configured) {
    if (!canConfigure) return null;
    const hint = dark
      ? "rounded-2xl border border-white/10 bg-black/50 p-5 text-left text-sm text-white/70 backdrop-blur-md"
      : "card p-5 text-sm text-muted";
    return (
      <section className={`${hint} ${className}`}>
        <h2 className={`text-xs font-bold uppercase tracking-wider ${dark ? "text-white/50" : "text-muted"}`}>
          Song recognition
        </h2>
        <p className="mt-2">
          Add a SoundHound key + endpoint, a Shazam (RapidAPI) key or an AudD token and every station
          page gains an “Identify this track” button that listens to the stream instead of trusting
          its metadata.{" "}
          <a href="/admin/settings#metadata" className="underline hover:text-ember">
            Admin → Server settings
          </a>
        </p>
      </section>
    );
  }

  const box = dark
    ? "rounded-2xl border border-white/10 bg-black/50 p-5 text-left backdrop-blur-md"
    : "card p-6";
  const label = dark ? "text-white/50" : "text-muted";
  const body = dark ? "text-white/70" : "text-muted";
  const line = dark ? "border-white/10" : "border-edge";
  const link = dark ? "text-white/90 hover:text-white" : "text-foreground hover:text-ember";
  const chip = dark ? "border-white/15 text-white/60" : "border-edge text-muted";
  const name = providerName(provider);

  return (
    <section className={`${box} ${className}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className={`text-xs font-bold uppercase tracking-wider ${label}`}>
          Now playing · <span style={{ color: accent }}>{name}</span>
        </h2>
        <button
          type="button"
          className={`btn ${dark ? "btn-ghost" : "btn-primary"} !py-1.5 !text-sm`}
          onClick={() => void identify()}
          disabled={busy}
        >
          {busy ? "Listening…" : result ? "Identify again" : "Identify this track"}
        </button>
      </div>

      <p className={`mt-1 text-[11px] ${label}`}>
        {busy
          ? "Sampling the live stream on the server — this takes a few seconds."
          : `${name} listens to a ~${result?.sampleSeconds ?? 12}s sample of this station's stream. No microphone needed.`}
      </p>

      {error ? (
        <p className="mt-3 rounded-lg border border-[#ff6a6a]/40 bg-[#ff6a6a]/10 px-3 py-2 text-sm text-[#ff9d9d]">
          {error}
        </p>
      ) : null}
      {note ? <p className={`mt-3 text-sm ${body}`}>{note}</p> : null}

      {result ? (
        <div className="mt-4 flex gap-4">
          {result.artwork ? (
            <>
              {/* eslint-disable-next-line @next/next/no-img-element -- remote artwork from the provider */}
              <img
                src={result.artwork}
                alt={result.album ? `Cover art for ${result.album}` : "Cover art"}
                className="h-24 w-24 shrink-0 rounded-xl object-cover ring-1 ring-white/15"
                loading="lazy"
              />
            </>
          ) : null}
          <div className="min-w-0">
            <div className={`text-lg font-bold ${dark ? "text-white" : "text-foreground"}`}>
              {result.title}
            </div>
            {result.artist ? (
              <div className={`text-sm ${body}`}>{result.artist}</div>
            ) : null}
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {[result.album, result.genre, result.releaseDate, result.label]
                .filter((v): v is string => Boolean(v))
                .slice(0, 4)
                .map((v) => (
                  <span
                    key={v}
                    className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${chip}`}
                  >
                    {v}
                  </span>
                ))}
            </div>
            {onAir && onAir.toLowerCase() !== `${result.artist ?? ""} - ${result.title}`.toLowerCase() ? (
              <p className={`mt-2 text-xs ${label}`}>
                Engine reported: <span className="font-mono">{onAir}</span>
              </p>
            ) : null}
          </div>
        </div>
      ) : null}

      <div className={`mt-4 flex flex-wrap items-center justify-between gap-3 border-t ${line} pt-3 text-[11px] ${label}`}>
        <span>
          {result
            ? `Recognised ${new Date(result.recognizedAt).toLocaleTimeString()} · via ${name}`
            : `Rewrites nothing — the station's own metadata stays untouched.`}
        </span>
        {result ? (
          <span className="flex flex-wrap items-center gap-3">
            {result.url ? (
              <a href={result.url} target="_blank" rel="noreferrer" className={`hover:underline ${link}`}>
                {name} page ↗
              </a>
            ) : null}
            {result.appleMusicUrl ? (
              <a href={result.appleMusicUrl} target="_blank" rel="noreferrer" className={`hover:underline ${link}`}>
                Apple Music ↗
              </a>
            ) : null}
            {result.spotifyUrl ? (
              <a href={result.spotifyUrl} target="_blank" rel="noreferrer" className={`hover:underline ${link}`}>
                Spotify ↗
              </a>
            ) : null}
          </span>
        ) : null}
      </div>
    </section>
  );
}
