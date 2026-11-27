"use client";

import { useEffect, useState } from "react";

/**
 * Last.fm artist card for a station: artist image, bio, tags, album art for the
 * on-air song and the artist's popular tracks. Polls the per-station endpoint
 * (which resolves the live now-playing title server-side) every 60s and stays
 * hidden until Last.fm is configured and an artist resolves.
 */

type Track = {
  name: string;
  artist: string;
  url: string;
  album: string | null;
  image: string | null;
  listeners: number | null;
};

type ArtistInfo = {
  name: string;
  url: string;
  image: string | null;
  bio: string;
  tags: string[];
  listeners: number | null;
  topTracks: Track[];
};

type LastfmData = {
  configured: boolean;
  source: string | null;
  artist: ArtistInfo | null;
  track: Track | null;
  error?: string | null;
};

export function LastfmCard({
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
  const [data, setData] = useState<LastfmData | null>(null);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch(`/api/stations/${stationId}/lastfm`, { cache: "no-store" });
        if (!res.ok) return;
        const json = (await res.json()) as LastfmData;
        if (alive) setData(json);
      } catch {
        /* network hiccup — keep the previous data */
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), 60_000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [stationId]);

  if (!data?.configured || !data.artist) return null;
  const a = data.artist;
  const t = data.track;

  const box = dark
    ? "rounded-2xl border border-white/10 bg-black/50 p-5 text-left backdrop-blur-md"
    : "card p-6";
  const label = dark ? "text-white/50" : "text-muted";
  const body = dark ? "text-white/70" : "text-muted";
  const line = dark ? "border-white/10" : "border-edge";
  const link = dark ? "text-white/90 hover:text-white" : "text-foreground hover:text-ember";

  return (
    <section className={`${box} ${className}`}>
      <div className="flex items-center justify-between gap-3">
        <h2 className={`text-xs font-bold uppercase tracking-wider ${label}`}>
          Now playing · <span style={{ color: accent }}>Last.fm</span>
        </h2>
        <span className={`min-w-0 truncate text-xs ${body}`}>
          {t ? (t.artist ? `${t.artist} — ${t.name}` : t.name) : data.source || ""}
        </span>
      </div>

      <div className="mt-4 flex gap-4">
        {a.image ? (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={a.image}
              alt={`${a.name} on Last.fm`}
              className="h-24 w-24 shrink-0 rounded-xl object-cover ring-1 ring-white/15"
              loading="lazy"
            />
          </>
        ) : null}
        <div className="min-w-0">
          <a
            href={a.url || "https://www.last.fm"}
            target="_blank"
            rel="noopener noreferrer"
            className={`text-lg font-bold hover:underline ${link}`}
          >
            {a.name}
          </a>
          {a.tags.length > 0 ? (
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {a.tags.map((tag) => (
                <span
                  key={tag}
                  className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${
                    dark ? "border-white/15 text-white/60" : "border-edge text-muted"
                  }`}
                >
                  {tag}
                </span>
              ))}
            </div>
          ) : null}
          {a.bio ? (
            <p className={`mt-2 line-clamp-3 text-sm leading-relaxed ${body}`}>{a.bio}</p>
          ) : null}
          {typeof a.listeners === "number" ? (
            <p className={`mt-2 text-xs ${label}`}>
              {a.listeners.toLocaleString()} Last.fm listeners
            </p>
          ) : null}
        </div>
      </div>

      {a.topTracks.length > 0 ? (
        <div className={`mt-4 border-t ${line} pt-3`}>
          <div className={`text-[11px] font-bold uppercase tracking-wider ${label}`}>
            Popular tracks
          </div>
          <ol className="mt-1.5">
            {a.topTracks.map((tr, i) => (
              <li
                key={`${tr.name}-${i}`}
                className={`flex items-center gap-3 border-t py-1.5 first:border-t-0 ${line}`}
              >
                <span className={`w-4 shrink-0 text-right text-xs ${label}`}>{i + 1}</span>
                {tr.image ? (
                  <>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={tr.image}
                      alt=""
                      className="h-8 w-8 shrink-0 rounded object-cover"
                      loading="lazy"
                    />
                  </>
                ) : null}
                <a
                  href={tr.url || "https://www.last.fm"}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={`min-w-0 flex-1 truncate text-sm hover:underline ${link}`}
                >
                  {tr.name}
                </a>
                {tr.artist ? (
                  <span className={`hidden shrink-0 text-xs sm:block ${body}`}>{tr.artist}</span>
                ) : null}
              </li>
            ))}
          </ol>
        </div>
      ) : null}

      <div
        className={`mt-4 flex items-center justify-between gap-3 border-t ${line} pt-3 text-[11px] ${label}`}
      >
        <a
          href="https://www.last.fm"
          target="_blank"
          rel="noopener noreferrer"
          className="hover:underline"
        >
          Powered by <span style={{ color: accent }}>Last.fm</span>
        </a>
        {t?.url ? (
          <a
            href={t.url}
            target="_blank"
            rel="noopener noreferrer"
            className="hover:underline"
          >
            Open on-air track ↗
          </a>
        ) : null}
      </div>
    </section>
  );
}
