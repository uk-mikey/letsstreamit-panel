"use client";

import { useEffect, useState } from "react";

type StatPoint = { ts: string; listeners: number; peak: number };

/** Pure SVG area chart of listener history — no chart dependency. */
export function ListenerChart({ stationId }: { stationId: string }) {
  const [points, setPoints] = useState<StatPoint[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    async function load() {
      try {
        const res = await fetch(`/api/stations/${stationId}/stats?hours=24`);
        if (!res.ok) throw new Error("bad status");
        const data = await res.json();
        if (alive) setPoints(data.stats ?? []);
      } catch {
        if (alive) setError("Stats unavailable.");
      }
    }
    load();
    const t = setInterval(load, 30_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [stationId]);

  if (error) return <p className="text-sm text-muted">{error}</p>;
  if (points === null) return <p className="text-sm text-muted">Loading stats…</p>;
  if (points.length === 0)
    return <p className="text-sm text-muted">No samples yet — start the stream to collect stats.</p>;

  const W = 560;
  const H = 160;
  const PAD = 6;
  const maxVal = Math.max(1, ...points.map((p) => Math.max(p.listeners, p.peak)));
  const stepX = points.length > 1 ? (W - PAD * 2) / (points.length - 1) : 0;

  const x = (i: number) => PAD + i * stepX;
  const y = (v: number) => H - PAD - (v / maxVal) * (H - PAD * 2);

  const line = points.map((p, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(p.listeners).toFixed(1)}`).join(" ");
  const area = `${line} L${x(points.length - 1).toFixed(1)},${H - PAD} L${x(0).toFixed(1)},${H - PAD} Z`;
  const peakLine = points.map((p, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(p.peak).toFixed(1)}`).join(" ");

  const last = points[points.length - 1];
  const allTimePeak = Math.max(...points.map((p) => p.peak));

  return (
    <div>
      <div className="mb-2 flex items-baseline justify-between">
        <div>
          <span className="text-2xl font-bold">{last.listeners}</span>
          <span className="ml-1 text-xs text-muted">now</span>
        </div>
        <div className="text-xs text-muted">peak {allTimePeak}</div>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Listener history">
        <defs>
          <linearGradient id="lsc-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#FF6A1A" stopOpacity="0.35" />
            <stop offset="100%" stopColor="#FF6A1A" stopOpacity="0.02" />
          </linearGradient>
        </defs>
        {/* gridlines */}
        {[0.25, 0.5, 0.75].map((f) => (
          <line
            key={f}
            x1={PAD}
            x2={W - PAD}
            y1={PAD + f * (H - PAD * 2)}
            y2={PAD + f * (H - PAD * 2)}
            stroke="#262b33"
            strokeWidth="1"
          />
        ))}
        <path d={area} fill="url(#lsc-fill)" />
        <path d={peakLine} fill="none" stroke="#FF3D2E" strokeWidth="1" strokeDasharray="3 3" opacity="0.55" />
        <path d={line} fill="none" stroke="#FF6A1A" strokeWidth="2.2" strokeLinejoin="round" />
        <circle cx={x(points.length - 1)} cy={y(last.listeners)} r="3.5" fill="#FF8A3D" />
      </svg>
      <div className="mt-1 flex justify-between text-[10px] text-muted">
        <span>24h ago</span>
        <span>now</span>
      </div>
      <div className="mt-2 flex gap-4 text-[10px] text-muted">
        <span className="flex items-center gap-1">
          <span className="inline-block h-0.5 w-4 bg-ember" /> listeners
        </span>
        <span className="flex items-center gap-1">
          <span className="inline-block h-0.5 w-4 bg-flame" /> peak
        </span>
      </div>
    </div>
  );
}
