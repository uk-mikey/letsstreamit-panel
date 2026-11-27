"use client";

import { useEffect, useState } from "react";

/**
 * Music metadata and lyrics for the on-air track — shown on the station pages
 * and the dashboard overview.
 *
 * One card, two key-free services: **MusicBrainz + Cover Art Archive** for the
 * release facts a station actually files and shows (album, year, label, ISRC,
 * cover) and **LRCLIB** for the words. Both are fetched from the panel's own
 * endpoints, which resolve the engine's on-air title server-side and cache the
 * answer, so a page of listeners costs one lookup per track rather than one per
 * tab — which matters because MusicBrainz allows one request per second.
 *
 * The card paints nothing when there is nothing to say: an untagged stream with
 * no lyrics and no metadata match stays invisible, exactly like the Last.fm and
 * recognition cards. Lyrics start collapsed — a listener listening to a track
 * is not necessarily reading it.
 */

type MbTrack = {
  recordingId: string;
  title: string;
  artist: string;
  releaseId: string | null;
  releaseTitle: string | null;
  year: string | null;
  label: string | null;
  isrc: string | null;
  durationSecs: number | null;
  score: number;
  genres: string[];
  artwork: string | null;
  url: string;
  source: "musicbrainz" | "acoustid";
  matchedAt: number;
};

type MetadataPayload = {
  available?: boolean;
  source?: string | null;
  match?: MbTrack | null;
  acoustid?: { enabled: boolean; needsChromaprint: boolean; used: boolean; error: string | null };
  recognizedFrom?: "musicbrainz" | "acoustid" | null;
  error?: string | null;
};

type Lyrics = {
  trackName: string | null;
  artistName: string | null;
  instrumental: boolean;
  plain: string | null;
  synced: string | null;
  match: "exact" | "search";
};

type LyricsPayload = {
  available?: boolean;
  match?: Lyrics | null;
  instrumental?: boolean;
  error?: string | null;
};

function mmss(secs: number): string {
  const m = Math.floor(secs / 60);
  const s = Math.round(secs % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function TrackInfoCard({
  stationId,
  accent = "#ff6a1a",
  dark = false,
  className = "",
}: {
  stationId: string;
  accent?: string;
  dark?: boolean;
  className?: string;
}) {
  const [meta, setMeta] = useState<MetadataPayload | null>(null);
  const [lyrics, setLyrics] = useState<LyricsPayload | null>(null);
  const [showLyrics, setShowLyrics] = useState(false);
  const [artFailed, setArtFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      const [m, l] = await Promise.all([
        fetch(`/api/stations/${stationId}/metadata`, { cache: "no-store" })
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null),
        fetch(`/api/stations/${stationId}/lyrics`, { cache: "no-store" })
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null),
      ]);
      if (!alive) return;
      if (m) setMeta(m as MetadataPayload);
      if (l) setLyrics(l as LyricsPayload);
    };
    void load();
    const timer = window.setInterval(() => void load(), 60_000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [stationId]);

  const track = meta?.match ?? null;
  const words = lyrics?.match ?? null;
  const instrumental = lyrics?.instrumental ?? false;
  const hasMetadata = Boolean(track);
  const hasLyrics = Boolean(words?.plain) || instrumental;
  // Nothing to say: stay out of the way.
  if (!hasMetadata && !hasLyrics) return null;

  const box = dark
    ? "rounded-2xl border border-white/10 bg-black/50 p-5 text-left backdrop-blur-md"
    : "card p-6";
  const label = dark ? "text-white/50" : "text-muted";
  const body = dark ? "text-white/70" : "text-muted";
  const line = dark ? "border-white/10" : "border-edge";
  const link = dark ? "text-white/90 hover:text-white" : "text-foreground hover:text-ember";
  const chip = dark ? "border-white/15 text-white/60" : "border-edge text-muted";
  const strong = dark ? "text-white" : "text-foreground";

  const facts = track
    ? [
        track.releaseTitle,
        track.year,
        track.label,
        track.isrc ? `ISRC ${track.isrc}` : null,
        track.durationSecs ? mmss(track.durationSecs) : null,
        ...track.genres.slice(0, 2),
      ].filter((v): v is string => Boolean(v))
    : [];

  return (
    <section className={`${box} ${className}`}>
      {hasMetadata ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className={`text-xs font-bold uppercase tracking-wider ${label}`}>
              Now playing · <span style={{ color: accent }}>MusicBrainz</span>
            </h2>
            {track!.source === "acoustid" ? (
              <span className={`text-[11px] ${label}`}>identified by a free audio fingerprint</span>
            ) : null}
          </div>

          <div className="mt-4 flex gap-4">
            {track!.artwork && !artFailed ? (
              <>
                {/* eslint-disable-next-line @next/next/no-img-element -- cover art from the Cover Art Archive */}
                <img
                  src={track!.artwork}
                  alt={track!.releaseTitle ? `Cover art for ${track!.releaseTitle}` : "Cover art"}
                  className="h-24 w-24 shrink-0 rounded-xl object-cover ring-1 ring-white/15"
                  loading="lazy"
                  onError={() => setArtFailed(true)}
                />
              </>
            ) : null}
            <div className="min-w-0">
              <div className={`text-lg font-bold ${strong}`}>{track!.title}</div>
              {track!.artist ? <div className={`text-sm ${body}`}>{track!.artist}</div> : null}
              {facts.length > 0 ? (
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {facts.map((fact) => (
                    <span
                      key={fact}
                      className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${chip}`}
                    >
                      {fact}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        </>
      ) : null}

      {hasLyrics ? (
        <div className={`${hasMetadata ? `mt-4 border-t ${line} pt-3` : ""}`}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className={`text-xs font-bold uppercase tracking-wider ${label}`}>
              Lyrics · <span style={{ color: accent }}>LRCLIB</span>
            </h2>
            {words?.plain ? (
              <button
                type="button"
                className={`btn ${dark ? "btn-ghost" : "btn-ghost"} !py-1 !text-xs`}
                onClick={() => setShowLyrics((v) => !v)}
                aria-expanded={showLyrics}
              >
                {showLyrics ? "Hide lyrics" : "Show lyrics"}
              </button>
            ) : null}
          </div>

          {instrumental && !words?.plain ? (
            <p className={`mt-2 text-sm ${body}`}>Instrumental — nothing to sing along to.</p>
          ) : null}
          {words?.plain ? (
            showLyrics ? (
              <pre
                className={`mt-2 max-h-72 overflow-auto whitespace-pre-wrap font-sans text-sm leading-relaxed ${body}`}
              >
                {words.plain}
              </pre>
            ) : (
              <p className={`mt-2 text-sm ${body}`}>
                {words.instrumental
                  ? "Instrumental — the lyrics line up with the music, but there are none to sing."
                  : words.synced
                    ? "Timed lyrics available — press Show lyrics."
                    : "Press Show lyrics to read them."}
              </p>
            )
          ) : null}
        </div>
      ) : null}

      <div className={`mt-4 flex flex-wrap items-center justify-between gap-3 border-t ${line} pt-3 text-[11px] ${label}`}>
        <span>
          Metadata from{" "}
          <a
            href="https://musicbrainz.org"
            target="_blank"
            rel="noreferrer"
            className="hover:underline"
          >
            MusicBrainz
          </a>{" "}
          · cover art from the{" "}
          <a
            href="https://coverartarchive.org"
            target="_blank"
            rel="noreferrer"
            className="hover:underline"
          >
            Cover Art Archive
          </a>
        </span>
        {track ? (
          <a href={track.url} target="_blank" rel="noreferrer" className={`hover:underline ${link}`}>
            Open recording ↗
          </a>
        ) : null}
      </div>
    </section>
  );
}
