"use client";

import {
  BACKGROUND_PRESETS,
  backgroundCss,
  type BackgroundConfig,
  type BackgroundMode,
  type BackgroundCategory,
} from "@/lib/backgrounds";
import { useState } from "react";

type Props = {
  value: BackgroundConfig;
  onChange: (next: BackgroundConfig) => void;
  /** Unique form-control ids when more than one picker is on a page. */
  idPrefix?: string;
};

const MODES: { id: BackgroundMode; label: string; hint: string }[] = [
  { id: "default", label: "Default", hint: "The plain flat theme surface — no background layer." },
  { id: "preset", label: "DJ & Studio Presets", hint: "Pick one of the curated DJ, club, or broadcast studio themes below." },
  { id: "gradient", label: "Custom gradient", hint: "Your own CSS gradient, e.g. linear-gradient(135deg, rgba(255,106,26,.25), transparent)." },
  { id: "image", label: "Image", hint: "An https:// image URL or a path on this app (like an uploaded asset)." },
];

const CATEGORIES: { id: BackgroundCategory | "all"; label: string }[] = [
  { id: "all", label: "All presets" },
  { id: "dj", label: "DJ & Club" },
  { id: "electronic", label: "Electronic" },
  { id: "studio", label: "Studio" },
  { id: "ambient", label: "Ambient" },
];

export function BackgroundPicker({ value, onChange, idPrefix = "bg" }: Props) {
  const css = backgroundCss(value);
  const [catFilter, setCatFilter] = useState<BackgroundCategory | "all">("all");

  function setMode(mode: BackgroundMode) {
    // Images sit behind text, so give them a sensible dim by default.
    onChange({ ...value, mode, dim: mode === "image" && value.dim === 0 ? 45 : value.dim });
  }

  const presetsToDisplay =
    catFilter === "all"
      ? BACKGROUND_PRESETS
      : BACKGROUND_PRESETS.filter((p) => p.category === catFilter);

  return (
    <div className="space-y-4">
      {/* Mode tabs */}
      <div className="flex flex-wrap gap-2">
        {MODES.map((m) => (
          <button
            key={m.id}
            type="button"
            className={`btn !py-1.5 !text-sm ${
              value.mode === m.id
                ? "border border-ember bg-ember/15 text-ember"
                : "btn-ghost"
            }`}
            onClick={() => setMode(m.id)}
          >
            {m.label}
          </button>
        ))}
      </div>

      {value.mode !== "default" ? (
        <p className="text-xs text-muted">{MODES.find((m) => m.id === value.mode)?.hint}</p>
      ) : null}

      {/* Preset swatches */}
      {value.mode === "preset" ? (
        <div className="space-y-3">
          {/* Category filter pills */}
          <div className="flex flex-wrap gap-1.5 border-b border-edge/60 pb-2">
            {CATEGORIES.map((cat) => (
              <button
                key={cat.id}
                type="button"
                className={`rounded-full px-2.5 py-0.5 text-xs font-medium transition ${
                  catFilter === cat.id
                    ? "bg-ember text-white"
                    : "bg-background text-muted hover:bg-raised hover:text-foreground"
                }`}
                onClick={() => setCatFilter(cat.id)}
              >
                {cat.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {presetsToDisplay.map((p) => (
              <button
                key={p.id}
                type="button"
                title={p.description || p.name}
                className={`group overflow-hidden rounded-lg border text-left transition ${
                  value.preset === p.id
                    ? "border-ember ring-2 ring-ember/40 shadow-sm shadow-ember/20"
                    : "border-edge-strong hover:border-ember/60"
                }`}
                onClick={() => onChange({ ...value, preset: p.id })}
              >
                <span
                  className="block h-14 w-full bg-cover bg-center transition group-hover:scale-105 duration-300"
                  style={{ backgroundImage: p.css }}
                />
                <div className="p-2">
                  <span className="block truncate text-xs font-semibold text-foreground">{p.name}</span>
                  {p.description ? (
                    <span className="mt-0.5 block line-clamp-1 text-[10px] text-muted">
                      {p.description}
                    </span>
                  ) : null}
                </div>
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {/* Custom gradient */}
      {value.mode === "gradient" ? (
        <div className="space-y-1.5">
          <label className={`block text-sm font-medium`} htmlFor={`${idPrefix}-gradient`}>
            CSS gradient
          </label>
          <input
            id={`${idPrefix}-gradient`}
            className="input font-mono !text-xs"
            spellCheck={false}
            placeholder="linear-gradient(135deg, rgba(255,106,26,.25), rgba(255,61,46,.12) 50%, transparent)"
            value={value.gradient}
            onChange={(e) => onChange({ ...value, gradient: e.target.value })}
          />
          <p className="text-xs text-muted">
            linear-, radial- or conic-gradient only — kept flat and safe for the theme.
          </p>
        </div>
      ) : null}

      {/* Image URL */}
      {value.mode === "image" ? (
        <div className="space-y-1.5">
          <label className={`block text-sm font-medium`} htmlFor={`${idPrefix}-image`}>
            Image URL
          </label>
          <input
            id={`${idPrefix}-image`}
            className="input font-mono !text-xs"
            spellCheck={false}
            placeholder="https://images.example.com/studio.jpg or /api/stations/…/asset/background"
            value={value.image}
            onChange={(e) => onChange({ ...value, image: e.target.value })}
          />
          <p className="text-xs text-muted">
            Best with a dark photo — use the dim slider below so text stays readable.
          </p>
        </div>
      ) : null}

      {/* Dim overlay */}
      {value.mode !== "default" ? (
        <div className="flex items-center gap-4">
          <label className="text-sm font-medium" htmlFor={`${idPrefix}-dim`}>
            Dark overlay
          </label>
          <input
            id={`${idPrefix}-dim`}
            type="range"
            min={0}
            max={85}
            value={value.dim}
            className="max-w-56 flex-1 accent-[var(--ember-500)]"
            onChange={(e) => onChange({ ...value, dim: Number(e.target.value) })}
          />
          <span className="w-10 text-right font-mono text-xs text-muted">{value.dim}%</span>
        </div>
      ) : null}

      {/* Live preview */}
      <div className="overflow-hidden rounded-lg border border-edge">
        <div
          className="flex h-24 items-center bg-cover bg-center bg-no-repeat px-4"
          style={css ? { backgroundImage: css } : undefined}
        >
          <span className="rounded bg-background/70 px-2 py-1 text-xs font-semibold text-foreground backdrop-blur">
            {value.mode === "default" ? "Default surface" : "Sample text over your background"}
          </span>
        </div>
      </div>
    </div>
  );
}
