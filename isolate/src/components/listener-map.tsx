"use client";

import { useEffect, useState } from "react";
import { COUNTRY_COORDS, countryName, flagOf, mapPoint } from "@/lib/geo";
import type { ListenerMapData } from "@/lib/listener-map";

/**
 * The map itself, with no fetching in it.
 *
 * Two screens draw it: the station dashboard, which polls the API while the page
 * is open, and the station's public page, which reads the same data on the
 * server and renders it once per visit. Keeping the drawing here means the map
 * looks identical in both places and only the source of the numbers differs.
 *
 * The dots are countries, not cities: the panel learns where a listen came from
 * through the edge header (`cf-ipcountry`, or whatever geo proxy an operator puts
 * in front of it — see `recordListenerHit`), so a country is the finest grain
 * that is actually known. Every country in src/lib/geo.ts is drawn faintly, which
 * is what turns the dot field into a recognisable world map; the ones with
 * listens glow in the brand colour and grow with the count.
 */
export function ListenerMapView({
  data,
  variant = "dashboard",
}: {
  data: ListenerMapData | null;
  /** "public" drops the operator-facing explanation of where geo data comes from. */
  variant?: "dashboard" | "public";
}) {
  const countries = data?.countries ?? [];
  const max = Math.max(1, ...countries.map((c) => c.hits));
  const total = countries.reduce((sum, c) => sum + c.hits, 0);
  const top = countries.slice(0, 6);
  const updated = data ? new Date(data.updatedAt).toLocaleTimeString() : null;

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex items-baseline gap-2">
          <span className="text-2xl font-bold">{data?.listeners ?? 0}</span>
          <span className="text-xs text-muted">listening now</span>
          {/* The public page already shows its own On air badge in the header;
              a second one here could disagree with it by a poll. */}
          {variant === "dashboard" ? (
            data?.online ? (
              <span className="badge badge-live">live</span>
            ) : (
              <span className="badge badge-stopped">off air</span>
            )
          ) : null}
        </div>
        <div className="text-xs text-muted">
          {countries.length} {countries.length === 1 ? "country" : "countries"} · 24h
          {updated ? ` · updated ${updated}` : ""}
        </div>
      </div>

      <svg
        viewBox="-186 -96 372 192"
        className="w-full"
        role="img"
        aria-label="World map of where this station's listeners tuned in from"
      >
        {/* Ocean and frame: the map is drawn in degrees, so these are the world's own edges. */}
        <rect
          x="-180"
          y="-90"
          width="360"
          height="180"
          rx="6"
          fill="var(--background)"
          stroke="var(--border)"
          strokeWidth="1"
        />
        {/* Graticule every 30°, faint enough to sit behind the dots. */}
        {[-150, -120, -90, -60, -30, 0, 30, 60, 90, 120, 150].map((lon) => (
          <line
            key={`lon-${lon}`}
            x1={lon}
            x2={lon}
            y1={-90}
            y2={90}
            stroke="var(--border)"
            strokeWidth="0.4"
            opacity="0.55"
          />
        ))}
        {[60, 30, 0, -30, -60].map((lat) => (
          <line
            key={`lat-${lat}`}
            x1={-180}
            x2={180}
            y1={-lat}
            y2={-lat}
            stroke="var(--border)"
            strokeWidth="0.4"
            opacity="0.55"
          />
        ))}

        {/* Every country the panel can place, as a faint dot field. */}
        {Object.keys(COUNTRY_COORDS).map((code) => {
          const at = mapPoint(code);
          if (!at) return null;
          return <circle key={code} cx={at.x} cy={at.y} r="1.1" fill="var(--muted)" opacity="0.35" />;
        })}

        {/* Countries with listens: a halo for the volume, a core for the place. */}
        {countries.map((country) => {
          const at = mapPoint(country.code);
          if (!at) return null;
          const weight = Math.sqrt(country.hits / max);
          const r = 1.6 + weight * 3.4;
          return (
            <g key={country.code}>
              <circle
                cx={at.x}
                cy={at.y}
                r={r * 2.6}
                fill="var(--ember-500)"
                opacity={0.1 + weight * 0.12}
              />
              <circle cx={at.x} cy={at.y} r={r} fill="var(--ember-500)">
                <title>
                  {countryName(country.code)} · {country.hits}{" "}
                  {country.hits === 1 ? "listen" : "listens"}
                </title>
              </circle>
            </g>
          );
        })}
      </svg>

      {countries.length ? (
        <ul className="mt-3 grid gap-x-4 gap-y-1 text-sm sm:grid-cols-2 lg:grid-cols-3">
          {top.map((country) => (
            <li key={country.code} className="flex items-baseline justify-between gap-2">
              <span className="min-w-0 truncate">
                <span aria-hidden className="mr-1.5">
                  {flagOf(country.code)}
                </span>
                {countryName(country.code)}
              </span>
              <span className="shrink-0 text-muted">
                {Math.round((country.hits / Math.max(1, total)) * 100)}%
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-3 text-sm text-muted">
          {variant === "public"
            ? "No listener locations to show yet."
            : "No locations yet. The country comes from the edge headers (Cloudflare sends cf-ipcountry), so a panel with no geo proxy in front of it records listens but cannot place them."}
        </p>
      )}

      {data && data.unlocated > 0 ? (
        <p className="mt-2 text-xs text-muted">
          {data.unlocated} {data.unlocated === 1 ? "listen has" : "listens have"} no country header and
          {data.unlocated === 1 ? " is" : " are"} not on the map.
        </p>
      ) : null}
    </div>
  );
}

/**
 * The dashboard's version: same map, refreshed every 20 seconds while the page
 * is open. The endpoint is the station's own (`/api/stations/<id>/listeners`),
 * so this card only exists for someone who can already see the station's data.
 */
export function ListenerMap({ stationId }: { stationId: string }) {
  const [data, setData] = useState<ListenerMapData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    async function load() {
      try {
        const res = await fetch(`/api/stations/${stationId}/listeners?hours=24`, {
          cache: "no-store",
        });
        if (!res.ok) throw new Error("bad status");
        const json = (await res.json()) as ListenerMapData;
        if (!alive) return;
        setData(json);
        setError(null);
      } catch {
        if (alive) setError("Listener map unavailable.");
      }
    }
    load();
    const timer = setInterval(load, 20_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [stationId]);

  if (error) return <p className="text-sm text-muted">{error}</p>;
  return <ListenerMapView data={data} />;
}
