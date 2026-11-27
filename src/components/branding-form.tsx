"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Alert, CopyButton, Field } from "@/components/ui";
import {
  BACKGROUND_PRESETS,
  type BackgroundCategory,
  findPreset,
} from "@/lib/backgrounds";
import {
  DEFAULT_MUSES_SKIN,
  MUSES_SKINS,
  musesEmbedCode,
  musesSettingsFor,
  musesStreamUrl,
} from "@/lib/muses";
import { SOCIAL_PLATFORMS, normalizeSocialUrl, type SocialPlatform } from "@/lib/social";
import { SocialIcon } from "@/components/social-icon";
import {
  ACCENT_PRESETS,
  DEFAULT_ACCENT,
  DEFAULT_RADIUS,
  DEFAULT_THEME_ID,
  MAX_RADIUS,
  MIN_RADIUS,
  THEMES,
  parseThemeConfig,
  themeById,
  themeSwatch,
  type ThemeConfig,
} from "@/lib/themes";

type Initial = {
  stationName: string;
  tagline: string;
  accent: string;
  slug: string | null;
  hasLogo: boolean;
  hasBackground: boolean;
  backgroundPreset: string | null;
  /** Serialised ThemeConfig, or null for the station default look. */
  theme: string | null;
  genre: string;
  directoryOptIn: boolean;
  kind: string;
  musesEnabled: boolean;
  musesSkin: string;
  musesVolume: number;
  musesAutoplay: boolean;
  socialFacebook: string | null;
  socialX: string | null;
  socialYoutube: string | null;
  socialInstagram: string | null;
  socialWebsite: string | null;
};

const CATEGORIES: { id: BackgroundCategory | "all"; label: string }[] = [
  { id: "all", label: "All DJ themes" },
  { id: "dj", label: "Club & DJ Booth" },
  { id: "electronic", label: "Electronic & Synth" },
  { id: "studio", label: "Radio Studio" },
  { id: "ambient", label: "Ambient & Chill" },
];

type Swatch = { background: string; panel: string; accent: string; foreground: string };

/** Miniature of a public page in a theme's palette, for the preset picker. */
function PaletteSwatch({ swatch }: { swatch: Swatch }) {
  return (
    <div className="h-16 w-full p-2" style={{ background: swatch.background }}>
      <div
        className="flex h-full w-full flex-col justify-center gap-1 rounded-md px-2"
        style={{ background: swatch.panel, border: `1px solid ${swatch.foreground}22` }}
      >
        <span className="h-2 w-8 rounded-full" style={{ background: swatch.accent }} />
        <span className="h-1.5 w-14 rounded-full" style={{ background: swatch.foreground, opacity: 0.6 }} />
        <span className="h-1.5 w-10 rounded-full" style={{ background: swatch.foreground, opacity: 0.3 }} />
      </div>
    </div>
  );
}

export function BrandingForm({
  stationId,
  initial,
  origin,
}: {
  stationId: string;
  initial: Initial;
  origin: string;
}) {
  const router = useRouter();
  const logoRef = useRef<HTMLInputElement>(null);
  const bgRef = useRef<HTMLInputElement>(null);
  const [tagline, setTagline] = useState(initial.tagline);
  const [accent, setAccent] = useState(initial.accent);
  const [slug, setSlug] = useState(initial.slug ?? "");
  const [backgroundPreset, setBackgroundPreset] = useState<string | null>(
    initial.backgroundPreset
  );
  const [categoryFilter, setCategoryFilter] = useState<BackgroundCategory | "all">("all");
  const [hasLogo, setHasLogo] = useState(initial.hasLogo);
  const [hasBg, setHasBg] = useState(initial.hasBackground);
  const [themeConfig, setThemeConfig] = useState<ThemeConfig | null>(() =>
    parseThemeConfig(initial.theme)
  );
  const [genre, setGenre] = useState(initial.genre);
  const [directoryOptIn, setDirectoryOptIn] = useState(initial.directoryOptIn);
  const [musesEnabled, setMusesEnabled] = useState(initial.musesEnabled);
  const [musesSkin, setMusesSkin] = useState(initial.musesSkin || DEFAULT_MUSES_SKIN);
  const [musesVolume, setMusesVolume] = useState(initial.musesVolume);
  const [musesAutoplay, setMusesAutoplay] = useState(initial.musesAutoplay);
  const [social, setSocial] = useState<Record<SocialPlatform, string>>({
    facebook: initial.socialFacebook ?? "",
    x: initial.socialX ?? "",
    youtube: initial.socialYoutube ?? "",
    instagram: initial.socialInstagram ?? "",
    website: initial.socialWebsite ?? "",
  });
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState<string | null>(null);

  const selectedPreset = findPreset(backgroundPreset);

  // Palette the public pages will use: the chosen preset, or the classic dark
  // look with the station accent above.
  const fallbackAccent = /^#[0-9a-fA-F]{6}$/.test(accent) ? accent : DEFAULT_ACCENT;
  const preview = themeSwatch(
    themeConfig ?? { id: DEFAULT_THEME_ID, accent: fallbackAccent, radius: DEFAULT_RADIUS }
  );

  const filteredPresets =
    categoryFilter === "all"
      ? BACKGROUND_PRESETS
      : BACKGROUND_PRESETS.filter((p) => p.category === categoryFilter);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setOk(false);
    try {
      const res = await fetch(`/api/stations/${stationId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tagline,
          accent,
          slug,
          backgroundPreset: backgroundPreset ?? null,
          theme: themeConfig
            ? { id: themeConfig.id, accent: themeConfig.accent, radius: themeConfig.radius }
            : null,
          genre,
          directoryOptIn,
          musesEnabled,
          musesSkin,
          musesVolume,
          musesAutoplay,
          socialFacebook: social.facebook || null,
          socialX: social.x || null,
          socialYoutube: social.youtube || null,
          socialInstagram: social.instagram || null,
          socialWebsite: social.website || null,
        }),
      });
      const data = await res.json();
      if (!res.ok) setError(data.error || "Save failed.");        else {
          setOk(true);
          setSlug(data.station?.slug ?? slug);
          setBackgroundPreset(data.station?.backgroundPreset ?? null);
          setThemeConfig(parseThemeConfig(data.station?.theme ?? null));
          setGenre(data.station?.genre ?? "");
          setDirectoryOptIn(!!data.station?.directoryOptIn);
          // Show exactly what was stored, so the fields match the public page.
          setSocial({
            facebook: data.station?.socialFacebook ?? "",
            x: data.station?.socialX ?? "",
            youtube: data.station?.socialYoutube ?? "",
            instagram: data.station?.socialInstagram ?? "",
            website: data.station?.socialWebsite ?? "",
          });
        }
    } catch {
      setError("Network error.");
    }
    setBusy(false);
    router.refresh();
  }

  async function upload(kind: "logo" | "background", file: File) {
    setUploading(kind);
    setError(null);
    try {
      const fd = new FormData();
      fd.append("kind", kind);
      fd.append("file", file);
      const res = await fetch(`/api/stations/${stationId}/branding`, { method: "POST", body: fd });
      const data = await res.json();
      if (!res.ok) setError(data.error || "Upload failed.");
      else if (kind === "logo") setHasLogo(true);
      else setHasBg(true);
    } catch {
      setError("Network error while uploading.");
    }
    setUploading(null);
    router.refresh();
  }

  async function clear(kind: "logo" | "background") {
    try {
      const res = await fetch(`/api/stations/${stationId}/branding?kind=${kind}`, { method: "DELETE" });
      if (res.ok) {
        if (kind === "logo") setHasLogo(false);
        else setHasBg(false);
      }
    } catch {
      setError("Network error.");
    }
    router.refresh();
  }

  const embedCode = `<iframe src="${origin}/embed/${stationId}" width="100%" height="220" style="border:0;overflow:hidden" allow="autoplay" title="Radio player"></iframe>`;

  // Muses is an audio player, so it is offered for audio stations only.
  const isAudio = initial.kind !== "video";
  const musesSettings = musesSettingsFor({
    kind: initial.kind,
    musesEnabled,
    musesSkin,
    musesVolume,
    musesAutoplay,
  });
  const musesCode = musesEmbedCode({
    streamUrl: musesStreamUrl(origin, stationId),
    title: initial.stationName || "LetsStreamIt",
    settings: musesSettings,
  });

  return (
    <div className="space-y-6">
      {error ? <Alert>{error}</Alert> : null}
      {ok ? <Alert kind="ok">Branding, theme &amp; DJ background saved.</Alert> : null}

      <form onSubmit={save} className="space-y-6">
        <Field label="Tagline" hint="Shown under your station name on the public page (max 140).">
          <input
            className="input"
            value={tagline}
            maxLength={140}
            placeholder="The best sounds after dark."
            onChange={(e) => setTagline(e.target.value)}
          />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Accent color">
            <div className="flex items-center gap-2">
              <input
                type="color"
                value={accent}
                onChange={(e) => setAccent(e.target.value)}
                className="h-10 w-12 cursor-pointer rounded border border-edge bg-transparent p-1"
                aria-label="Accent color picker"
              />
              <input
                className="input font-mono"
                value={accent}
                pattern="^#[0-9a-fA-F]{6}$"
                onChange={(e) => setAccent(e.target.value)}
              />
            </div>
          </Field>
          <Field label="Page address" hint="Public URL: /s/your-name">
            <input
              className="input"
              value={slug}
              placeholder="my-station"
              onChange={(e) => setSlug(e.target.value.toLowerCase())}
            />
          </Field>
        </div>

        {/* Public directory listing */}
        <div className="rounded-xl border border-edge bg-raised/50 p-5 backdrop-blur-sm">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="text-sm font-bold">Station directory</div>
              <p className="mt-1 text-xs text-muted">
                List this station on the panel&apos;s public directory at{" "}
                <code className="font-mono">/stations</code>, where listeners browse by name and
                genre. Off by default — nothing is listed until you tick this.
              </p>
            </div>
            <label className="flex shrink-0 cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                className="h-4 w-4 accent-[var(--ember-500)]"
                checked={directoryOptIn}
                onChange={(e) => setDirectoryOptIn(e.target.checked)}
              />
              <span className="text-xs font-semibold">
                {directoryOptIn ? "Listed" : "Not listed"}
              </span>
            </label>
          </div>
          <div className="mt-4 max-w-sm">
            <Field label="Genre" hint="Shown as a tag in the directory, e.g. Drum & Bass, Talk.">
              <input
                className="input"
                value={genre}
                maxLength={40}
                placeholder="Drum & Bass"
                onChange={(e) => setGenre(e.target.value)}
              />
            </Field>
          </div>
        </div>

        {/* Public page theme */}
        <div className="rounded-xl border border-edge bg-raised/50 p-5 backdrop-blur-sm">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-sm font-bold">Public page theme</span>
                <span className="badge badge-ember !normal-case text-[10px]">
                  {themeConfig ? themeById(themeConfig.id).name : "Station default"}
                </span>
              </div>
              <p className="mt-1 text-xs text-muted">
                Palette for this station&apos;s public pages — landing page, embed player, now
                playing, episodes and history. <strong>Station default</strong> keeps the classic
                dark page with the accent color above; a preset repaints the surfaces and brings
                its own accent (which you can override below).
              </p>
            </div>
            {themeConfig ? (
              <button
                type="button"
                className="btn btn-ghost !py-1 !px-2.5 !text-xs text-muted hover:text-foreground"
                onClick={() => setThemeConfig(null)}
              >
                Use station default
              </button>
            ) : null}
          </div>

          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {/* Station default: dark hero + the accent color above */}
            <button
              type="button"
              title="Classic dark public page with your accent color"
              className={`group relative overflow-hidden rounded-lg border text-left transition ${
                themeConfig === null
                  ? "border-ember ring-2 ring-ember/50"
                  : "border-edge hover:border-ember/60"
              }`}
              onClick={() => setThemeConfig(null)}
            >
              <PaletteSwatch swatch={preview} />
              <div className="p-2">
                <div className="flex items-center justify-between">
                  <span className="truncate text-xs font-semibold">Station default</span>
                  {themeConfig === null ? (
                    <span className="text-[10px] font-bold text-ember">Active</span>
                  ) : null}
                </div>
                <p className="mt-0.5 line-clamp-1 text-[10px] text-muted">
                  Dark page + your accent
                </p>
              </div>
            </button>

            {THEMES.map((t) => {
              const active = themeConfig?.id === t.id;
              const swatch = themeSwatch({
                id: t.id,
                accent: active ? themeConfig.accent : null,
                radius: t.radius,
              });
              return (
                <button
                  key={t.id}
                  type="button"
                  title={t.description}
                  className={`group relative overflow-hidden rounded-lg border text-left transition ${
                    active
                      ? "border-ember ring-2 ring-ember/50 shadow-lg shadow-ember/10"
                      : "border-edge hover:border-ember/60"
                  }`}
                  onClick={() =>
                    setThemeConfig((prev) => ({
                      id: t.id,
                      // Keep the accent/radius the owner already tuned for this preset.
                      accent: prev?.id === t.id ? prev.accent : null,
                      radius: prev?.id === t.id ? prev.radius : t.radius,
                    }))
                  }
                >
                  <PaletteSwatch swatch={swatch} />
                  <div className="p-2">
                    <div className="flex items-center justify-between gap-1">
                      <span className="truncate text-xs font-semibold">{t.name}</span>
                      {active ? (
                        <span className="text-[10px] font-bold text-ember">Active</span>
                      ) : null}
                    </div>
                    <p className="mt-0.5 line-clamp-1 text-[10px] text-muted">
                      {t.mode === "light" ? "Light" : "Dark"} · {t.description}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>

          {themeConfig ? (
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <Field
                label="Theme accent"
                hint="Drives the ember ramp, buttons and the on-air dot on your public pages. Unset = the preset's own accent."
              >
                <div className="flex flex-wrap items-center gap-2">
                  {ACCENT_PRESETS.map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      aria-label={`Theme accent ${hex}`}
                      onClick={() => setThemeConfig({ ...themeConfig, accent: hex })}
                      className={`h-6 w-6 rounded-full border transition ${
                        themeConfig.accent === hex
                          ? "border-[var(--foreground)]"
                          : "border-[var(--border-strong)]"
                      }`}
                      style={{ background: hex }}
                    />
                  ))}
                  <input
                    type="color"
                    aria-label="Custom theme accent"
                    className="h-7 w-9 cursor-pointer rounded border border-[var(--border-strong)] bg-transparent"
                    value={themeConfig.accent ?? themeById(themeConfig.id).accent}
                    onChange={(e) => setThemeConfig({ ...themeConfig, accent: e.target.value })}
                  />
                  <button
                    type="button"
                    className="btn btn-ghost !px-2 !py-1 !text-xs"
                    onClick={() => setThemeConfig({ ...themeConfig, accent: fallbackAccent })}
                  >
                    Use accent color above
                  </button>
                  {themeConfig.accent !== null ? (
                    <button
                      type="button"
                      className="btn btn-ghost !px-2 !py-1 !text-xs"
                      onClick={() => setThemeConfig({ ...themeConfig, accent: null })}
                    >
                      Preset accent
                    </button>
                  ) : null}
                </div>
              </Field>
              <Field
                label={`Corner radius — ${themeConfig.radius.toFixed(1)} rem`}
                hint="0 keeps every corner square, 1.4 is very round."
              >
                <input
                  type="range"
                  min={MIN_RADIUS}
                  max={MAX_RADIUS}
                  step={0.1}
                  className="w-full accent-[var(--ember-500)]"
                  value={themeConfig.radius}
                  onChange={(e) => setThemeConfig({ ...themeConfig, radius: Number(e.target.value) })}
                />
              </Field>
            </div>
          ) : (
            <p className="mt-3 text-[11px] italic text-muted">
              Pick a preset to fine-tune its accent and corner radius.
            </p>
          )}

          <div className="mt-4 flex items-center gap-3 rounded-lg border border-edge bg-background/80 px-3 py-2">
            <div
              className="flex h-9 shrink-0 items-center gap-2 rounded-md px-3"
              style={{ background: preview.background, border: `1px solid ${preview.foreground}22` }}
            >
              <span className="h-2.5 w-2.5 rounded-full" style={{ background: preview.accent }} />
              <span
                className="h-1.5 w-14 rounded-full"
                style={{ background: preview.foreground, opacity: 0.6 }}
              />
            </div>
            <div className="min-w-0 text-xs">
              <div className="font-semibold text-foreground">
                {themeConfig ? themeById(themeConfig.id).name : "Station default"}
              </div>
              <div className="truncate text-muted">
                {themeConfig
                  ? themeById(themeConfig.id).description
                  : "Classic dark pages with your accent color"}
              </div>
            </div>
          </div>
        </div>

        {/* DJ Background Library */}
        <div className="rounded-xl border border-edge bg-raised/50 p-5 backdrop-blur-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <span className="text-sm font-bold">DJ Landing Backgrounds</span>
                <span className="badge badge-ember !normal-case text-[10px]">
                  {BACKGROUND_PRESETS.length} presets
                </span>
              </div>
              <p className="mt-1 text-xs text-muted">
                Choose a curated DJ booth, club laser, vinyl, or radio studio theme for your public landing page.
              </p>
            </div>
            {backgroundPreset ? (
              <button
                type="button"
                className="btn btn-ghost !py-1 !px-2.5 !text-xs text-muted hover:text-foreground"
                onClick={() => setBackgroundPreset(null)}
              >
                Reset to accent gradient
              </button>
            ) : null}
          </div>

          {/* Category filter tabs */}
          <div className="mt-3 flex flex-wrap gap-1.5 border-b border-edge/60 pb-3">
            {CATEGORIES.map((cat) => (
              <button
                key={cat.id}
                type="button"
                className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                  categoryFilter === cat.id
                    ? "bg-ember text-white shadow-sm"
                    : "bg-background text-muted hover:bg-raised hover:text-foreground"
                }`}
                onClick={() => setCategoryFilter(cat.id)}
              >
                {cat.label}
              </button>
            ))}
          </div>

          {/* Preset grid */}
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {/* Default accent option */}
            <button
              type="button"
              className={`group relative overflow-hidden rounded-lg border text-left transition ${
                backgroundPreset === null
                  ? "border-ember ring-2 ring-ember/50"
                  : "border-edge hover:border-ember/60"
              }`}
              onClick={() => setBackgroundPreset(null)}
            >
              <div
                className="h-16 w-full"
                style={{
                  background: `radial-gradient(ellipse at 30% 20%, ${accent}44, transparent 70%), linear-gradient(180deg, #161a22 0%, #08090c 100%)`,
                }}
              />
              <div className="p-2">
                <div className="flex items-center justify-between">
                  <span className="truncate text-xs font-semibold">Station Accent</span>
                  {backgroundPreset === null ? (
                    <span className="text-[10px] font-bold text-ember">Active</span>
                  ) : null}
                </div>
                <p className="mt-0.5 line-clamp-1 text-[10px] text-muted">
                  Dynamic glow matching your hex
                </p>
              </div>
            </button>

            {/* Curated DJ presets */}
            {filteredPresets.map((p) => {
              const isSelected = backgroundPreset === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  title={p.description || p.name}
                  className={`group relative overflow-hidden rounded-lg border text-left transition ${
                    isSelected
                      ? "border-ember ring-2 ring-ember/50 shadow-lg shadow-ember/10"
                      : "border-edge hover:border-ember/60"
                  }`}
                  onClick={() => setBackgroundPreset(p.id)}
                >
                  <div
                    className="h-16 w-full bg-cover bg-center transition group-hover:scale-105 duration-300"
                    style={{ backgroundImage: p.css }}
                  />
                  <div className="p-2">
                    <div className="flex items-center justify-between">
                      <span className="truncate text-xs font-semibold">{p.name}</span>
                      {isSelected ? (
                        <span className="text-[10px] font-bold text-ember">Active</span>
                      ) : null}
                    </div>
                    {p.description ? (
                      <p className="mt-0.5 line-clamp-1 text-[10px] text-muted">
                        {p.description}
                      </p>
                    ) : null}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Active selection banner */}
          <div className="mt-4 flex items-center justify-between rounded-lg border border-edge bg-background/80 px-3 py-2 text-xs">
            <span className="text-muted">Selected background:</span>
            <span className="font-semibold text-foreground">
              {selectedPreset ? selectedPreset.name : "Station Accent Gradient"}
            </span>
          </div>
          {hasBg ? (
            <p className="mt-2 text-[11px] text-muted italic">
              Note: You currently have a custom uploaded image below, which takes priority. Remove it to display your chosen DJ preset.
            </p>
          ) : null}
        </div>

        {/* Muses Radio Player — https://www.muses.org */}
        {isAudio ? (
          <div className="rounded-xl border border-edge bg-raised/50 p-5 backdrop-blur-sm">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-bold">Muses Radio Player</span>
                  <a
                    href="https://www.muses.org"
                    target="_blank"
                    rel="noreferrer"
                    className="text-[10px] font-semibold uppercase tracking-widest text-ember hover:underline"
                  >
                    muses.org ↗
                  </a>
                </div>
                <p className="mt-1 text-xs text-muted">
                  A free HTML5 player for community radio. Pick a skin, then copy the code into your
                  own website — it plays your station straight from this panel.
                </p>
              </div>
              <label className="flex shrink-0 cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-[#ff6a1a]"
                  checked={musesEnabled}
                  onChange={(e) => setMusesEnabled(e.target.checked)}
                />
                <span className="text-xs font-semibold">
                  {musesEnabled ? "Enabled" : "Disabled"}
                </span>
              </label>
            </div>

            <div className="mt-4">
              <div className="mb-2 text-xs font-semibold text-muted">Skin</div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {MUSES_SKINS.map((s) => {
                  const active = s.id === musesSettings.skin.id;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => setMusesSkin(s.id)}
                      className={`rounded-lg border px-2.5 py-2 text-left transition ${
                        active
                          ? "border-ember ring-2 ring-ember/50"
                          : "border-edge hover:border-ember/60"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="truncate text-xs font-semibold">{s.label}</span>
                        {active ? (
                          <span className="text-[9px] font-bold text-ember">Active</span>
                        ) : null}
                      </div>
                      <div className="mt-0.5 font-mono text-[10px] text-muted">
                        {s.width}×{s.height}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <Field label={`Volume — ${musesVolume}%`}>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  value={musesVolume}
                  onChange={(e) => setMusesVolume(Number(e.target.value))}
                  className="w-full accent-[#ff6a1a]"
                />
              </Field>
              <Field label="Autoplay" hint="Browsers usually block audio that starts on its own.">
                <label className="flex cursor-pointer items-center gap-2 pt-2">
                  <input
                    type="checkbox"
                    className="h-4 w-4 accent-[#ff6a1a]"
                    checked={musesAutoplay}
                    onChange={(e) => setMusesAutoplay(e.target.checked)}
                  />
                  <span className="text-sm">Start playing automatically</span>
                </label>
              </Field>
            </div>

            <div className="mt-4 rounded-lg border border-edge bg-background/80 p-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-xs font-semibold">
                    Embed code for your website
                    <span className="ml-2 font-normal text-muted">
                      {musesSettings.skin.label} · {musesSettings.skin.width}×
                      {musesSettings.skin.height} · vol {musesVolume}%
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-muted">
                    Paste this anywhere in your site&apos;s HTML. It needs an internet connection to
                    load the player from Muses.
                  </p>
                </div>
                <CopyButton value={musesCode} label="Copy code" />
              </div>
              <pre className="mt-2 max-h-44 overflow-auto rounded bg-black/40 p-2.5 text-[10px] leading-relaxed text-white/80">
                {musesCode}
              </pre>
            </div>

            <p className="mt-3 text-[11px] text-muted">
              Save to apply. Enabling this also shows the player on your public station page at{" "}
              <code className="font-mono">{slug ? `/s/${slug}` : "/s/your-station"}</code>.
            </p>
          </div>
        ) : (
          <div className="rounded-xl border border-edge bg-raised/40 p-5 text-xs text-muted">
            <span className="font-semibold text-foreground">Muses Radio Player</span> is not
            offered for live video stations — it plays an audio stream. Your video station already
            has an embeddable player.
          </div>
        )}

        {/* Social & website links */}
        <div className="rounded-xl border border-edge bg-raised/50 p-5 backdrop-blur-sm">
          <div>
            <span className="text-sm font-bold">Social &amp; website links</span>
            <p className="mt-1 text-xs text-muted">
              Shown as icons on your public station page. A bare name like{" "}
              <code className="font-mono">@yourhandle</code> is expanded to the full profile URL
              automatically; leave a field empty to hide that icon.
            </p>
          </div>

          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            {SOCIAL_PLATFORMS.map((p) => {
              const raw = social[p.platform];
              // Live preview of what will actually be linked, so a typo shows
              // up here instead of on the public page.
              const preview = raw ? normalizeSocialUrl(p.platform, raw) : null;
              const invalid = !!raw && !preview;
              return (
                <Field
                  key={p.platform}
                  label={
                    <span className="flex items-center gap-2">
                      <SocialIcon platform={p.platform} className="h-4 w-4" />
                      {p.label}
                    </span>
                  }
                >
                  <input
                    className="input"
                    value={raw}
                    placeholder={p.placeholder}
                    inputMode="url"
                    autoComplete="off"
                    spellCheck={false}
                    aria-invalid={invalid}
                    onChange={(e) =>
                      setSocial((s) => ({ ...s, [p.platform]: e.target.value }))
                    }
                  />
                  {invalid ? (
                    <span className="block text-xs text-[#ff8a80]">
                      Not a valid web address — this icon will not be shown.
                    </span>
                  ) : preview ? (
                    <span className="block truncate font-mono text-[11px] text-muted">{preview}</span>
                  ) : null}
                </Field>
              );
            })}
          </div>
        </div>

        <button className="btn btn-primary" disabled={busy}>
          {busy ? "Saving…" : "Save branding, theme, background, Muses player & links"}
        </button>
      </form>

      <div className="grid gap-4 sm:grid-cols-2">
        {/* Logo */}
        <div className="rounded-lg border border-edge bg-raised p-4">
          <div className="text-sm font-semibold">Profile image</div>
          <p className="mt-1 text-xs text-muted">PNG, JPEG, WebP or GIF · up to 5MB.</p>
          <input
            ref={logoRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            className="hidden"
            onChange={(e) => e.target.files?.[0] && upload("logo", e.target.files[0])}
          />
          <div className="mt-3 flex items-center gap-3">
            <button className="btn btn-ghost !py-1.5 !text-xs" onClick={() => logoRef.current?.click()}>
              {uploading === "logo" ? "Uploading…" : hasLogo ? "Replace image" : "Upload image"}
            </button>
            {hasLogo ? (
              <button className="btn btn-ghost !py-1.5 !text-xs text-[#ff6a6a]" onClick={() => clear("logo")}>
                Remove
              </button>
            ) : null}
          </div>
        </div>

        {/* Custom Uploaded Background */}
        <div className="rounded-lg border border-edge bg-raised p-4">
          <div className="text-sm font-semibold">Custom uploaded photo</div>
          <p className="mt-1 text-xs text-muted">Upload your own DJ booth photo (overrides presets).</p>
          <input
            ref={bgRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            className="hidden"
            onChange={(e) => e.target.files?.[0] && upload("background", e.target.files[0])}
          />
          <div className="mt-3 flex items-center gap-3">
            <button className="btn btn-ghost !py-1.5 !text-xs" onClick={() => bgRef.current?.click()}>
              {uploading === "background" ? "Uploading…" : hasBg ? "Replace photo" : "Upload photo"}
            </button>
            {hasBg ? (
              <button className="btn btn-ghost !py-1.5 !text-xs text-[#ff6a6a]" onClick={() => clear("background")}>
                Remove photo
              </button>
            ) : null}
          </div>
        </div>
      </div>

      <div className="rounded-lg border border-edge bg-raised p-4">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-sm font-semibold">Public landing page</div>
            <code className="mt-1 block truncate font-mono text-xs text-muted">
              {slug ? `/s/${slug}` : "save a page address first"}
            </code>
          </div>
          {slug ? (
            <a
              href={`/s/${slug}`}
              target="_blank"
              rel="noreferrer"
              className="btn btn-ghost !py-1.5 !text-xs shrink-0"
            >
              Open public page ↗
            </a>
          ) : null}
        </div>
        {embedCode ? (
          <div className="mt-3 flex items-center justify-between gap-3 border-t border-edge pt-3">
            <div className="min-w-0">
              <div className="text-sm font-semibold">Embed player</div>
              <code className="mt-1 block truncate font-mono text-xs text-muted">iframe · /embed/…</code>
            </div>
            <CopyButton value={embedCode} />
          </div>
        ) : null}
      </div>
    </div>
  );
}
