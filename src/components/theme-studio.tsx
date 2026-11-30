"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  ACCENT_PRESETS,
  MAX_RADIUS,
  MIN_RADIUS,
  THEMES,
  THEME_COOKIE,
  applyThemeToDocument,
  contrastRatio,
  serializeThemeConfig,
  sameThemeConfig,
  themeById,
  themeExportCss,
  themeSwatch,
  themeVariables,
  type ThemeConfig,
} from "@/lib/themes";
import { HeadingIcon } from "@/components/heading-icon";

/**
 * Theme studio.
 *
 * A floating control (bottom-right) that opens the panel every theme in
 * `src/lib/themes.ts` is built from: preset, accent, corner radius — with live
 * preview on the page underneath, a contrast readout, per-browser saving and
 * (for admins) setting the install-wide default.
 *
 * Nothing is persisted until "Save for me": while you are tweaking, only the
 * live DOM is touched, so an accidental change is one "Reset" away.
 */

function writeCookie(config: ThemeConfig) {
  const secure = typeof location !== "undefined" && location.protocol === "https:" ? "; secure" : "";
  document.cookie = `${THEME_COOKIE}=${encodeURIComponent(
    serializeThemeConfig(config)
  )}; path=/; max-age=31536000; samesite=lax${secure}`;
}

function clearCookie() {
  document.cookie = `${THEME_COOKIE}=; path=/; max-age=0; samesite=lax`;
}

function Swatch({ config }: { config: ThemeConfig }) {
  const s = themeSwatch(config);
  return (
    <span
      aria-hidden
      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border"
      style={{ background: s.background, borderColor: s.panel }}
    >
      <span className="h-3.5 w-3.5 rounded-full" style={{ background: s.accent }} />
    </span>
  );
}

function ContrastRow({ label, ratio }: { label: string; ratio: number }) {
  const ok = ratio >= 4.5;
  return (
    <div className="flex items-center justify-between gap-3 text-xs">
      <span className="text-[var(--muted)]">{label}</span>
      <span className={ok ? "text-[var(--ok)]" : "text-[var(--danger-text)]"}>
        {ratio.toFixed(1)}:1 {ok ? "AA" : "low"}
      </span>
    </div>
  );
}

export default function ThemeStudio({
  initial,
  siteDefault,
}: {
  initial: ThemeConfig;
  siteDefault: ThemeConfig;
}) {
  const [open, setOpen] = useState(false);
  const [config, setConfig] = useState<ThemeConfig>(initial);
  const [saved, setSaved] = useState<ThemeConfig>(initial);
  const [defaults, setDefaults] = useState<ThemeConfig>(siteDefault);
  /** null until the panel is first opened — see the probe effect below. */
  const [isAdmin, setIsAdmin] = useState<boolean | null>(null);
  const [status, setStatus] = useState<{ kind: "ok" | "error" | "info"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const probedAdmin = useRef(false);

  const dirty = !sameThemeConfig(config, saved);
  const vars = useMemo(() => themeVariables(config), [config]);
  const foreground = vars.foreground ?? "#eceef2";
  const background = vars.background ?? "#0b0d10";
  const accentTint = vars["ember-400"] ?? "#ff8a3d";
  const accent = vars["ember-500"] ?? "#ff6a1a";
  const preset = themeById(config.id);

  // Preview every tweak immediately on the page behind the panel.
  useEffect(() => {
    applyThemeToDocument(config);
  }, [config]);

  // Whether this visitor may set the install-wide default is a question for the
  // server — but asking it on every page render would cost a session lookup on
  // public pages too, so it is asked once, the first time the panel is opened.
  // A 403 from the admin endpoint is the answer for everyone else.
  useEffect(() => {
    if (!open || probedAdmin.current) return;
    probedAdmin.current = true;
    let alive = true;
    (async () => {
      try {
        const res = await fetch("/api/admin/settings");
        if (alive) setIsAdmin(res.ok);
      } catch {
        if (alive) setIsAdmin(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [open]);

  // Escape closes the panel.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  function patch(next: Partial<ThemeConfig>) {
    setStatus(null);
    setConfig((prev) => ({ ...prev, ...next }));
  }

  function saveForMe() {
    writeCookie(config);
    try {
      // The legacy key only ever held "light"/"dark"; the cookie supersedes it.
      localStorage.removeItem(THEME_COOKIE);
    } catch {
      /* storage disabled — the cookie is what the server reads anyway */
    }
    setSaved(config);
    setStatus({ kind: "ok", text: "Saved for this browser." });
  }

  function resetToDefault() {
    clearCookie();
    setConfig(defaults);
    setSaved(defaults);
    setStatus({ kind: "info", text: "Back to the site default." });
  }

  async function makeSiteDefault() {
    setBusy(true);
    setStatus(null);
    try {
      const res = await fetch("/api/admin/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ appTheme: config }),
      });
      const data = (await res.json().catch(() => ({}))) as { appTheme?: ThemeConfig; error?: string };
      if (!res.ok) {
        setStatus({ kind: "error", text: data.error || "Could not save the site default." });
        return;
      }
      const next = data.appTheme ?? config;
      setDefaults(next);
      setStatus({ kind: "ok", text: "Saved as the site default for everyone." });
    } catch {
      setStatus({ kind: "error", text: "Network error while saving the site default." });
    } finally {
      setBusy(false);
    }
  }

  async function copyCss() {
    try {
      await navigator.clipboard.writeText(themeExportCss(config));
      setStatus({ kind: "ok", text: "CSS copied to the clipboard." });
    } catch {
      setStatus({ kind: "error", text: "Clipboard unavailable — copy from the console instead." });
      console.info(themeExportCss(config));
    }
  }

  return (
    <>
      <div className="fixed bottom-5 right-5 z-50 flex flex-col items-end gap-2">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-label="Open the theme studio"
          title="Theme studio"
          className="btn btn-ghost h-10 w-10 !rounded-full !p-0 shadow-lg"
          style={{ background: "var(--background-panel)" }}
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="13.5" cy="6.5" r="2.5" />
            <circle cx="17.5" cy="14.5" r="2.5" />
            <circle cx="8.5" cy="7.5" r="2.5" />
            <circle cx="6.5" cy="15.5" r="2.5" />
            <path d="M12 22a4 4 0 0 1 0-8 4 4 0 0 0 0-8" />
          </svg>
        </button>
      </div>

      {open ? (
        <div
          className="fixed inset-0 z-40"
          onClick={(e) => {
            if (panelRef.current && !panelRef.current.contains(e.target as Node)) setOpen(false);
          }}
        >
          <div
            ref={panelRef}
            role="dialog"
            aria-label="Theme studio"
            className="card absolute bottom-20 right-5 max-h-[76vh] w-[min(22rem,calc(100vw-2.5rem))] overflow-y-auto p-4 shadow-2xl"
            style={{ background: "var(--background-panel)" }}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="flex items-center gap-2 text-sm font-bold"><HeadingIcon icon="🎨" className="text-sm" />Theme studio</h2>
                <p className="mt-0.5 text-xs text-[var(--muted)]">
                  Preview applies instantly · save to keep it in this browser
                </p>
              </div>
              <span className="badge badge-ember shrink-0">{preset.mode}</span>
            </div>

            {/* Presets */}
            <div className="mt-4">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--muted)]">
                Preset
              </div>
              <div className="mt-2 grid grid-cols-2 gap-2">
                {THEMES.map((t) => {
                  const active = t.id === config.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => patch({ id: t.id })}
                      aria-pressed={active}
                      title={t.description}
                      className={`flex items-center gap-2 rounded-[var(--radius-sm)] border p-2 text-left transition ${
                        active
                          ? "border-[var(--ember-500)] bg-[var(--background-raised)]"
                          : "border-[var(--border)] hover:border-[var(--border-strong)]"
                      }`}
                    >
                      <Swatch config={{ id: t.id, accent: null, radius: t.radius }} />
                      <span className="min-w-0">
                        <span className="block truncate text-xs font-semibold">{t.name}</span>
                        <span className="block text-[10px] uppercase tracking-wide text-[var(--muted)]">
                          {t.mode}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
              <p className="mt-1.5 text-[11px] text-[var(--muted)]">{preset.description}</p>
            </div>

            {/* Accent */}
            <div className="mt-4">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--muted)]">
                  Accent
                </span>
                <button
                  type="button"
                  onClick={() => patch({ accent: null })}
                  className="text-[11px] text-[var(--muted)] underline-offset-2 hover:underline"
                >
                  use preset
                </button>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {ACCENT_PRESETS.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    aria-label={`Accent ${hex}`}
                    onClick={() => patch({ accent: hex })}
                    className={`h-6 w-6 rounded-full border transition ${
                      config.accent === hex ? "border-[var(--foreground)]" : "border-[var(--border)]"
                    }`}
                    style={{ background: hex }}
                  />
                ))}
                <label className="ml-1 inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-[var(--muted)]">
                  custom
                  <input
                    type="color"
                    value={config.accent ?? preset.accent}
                    onChange={(e) => patch({ accent: e.target.value })}
                    aria-label="Custom accent colour"
                    className="h-6 w-8 cursor-pointer rounded border border-[var(--border)] bg-transparent"
                  />
                </label>
              </div>
              <p className="mt-1.5 text-[11px] text-[var(--muted)]">
                The ember ramp (400/500/600, gradient partner, on-air dot) is derived from this
                colour and auto-corrected until it is readable.
              </p>
            </div>

            {/* Radius */}
            <div className="mt-4">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--muted)]">
                  Corner radius
                </span>
                <span className="text-[11px] text-[var(--muted)]">
                  {config.radius.toFixed(1)} rem
                  {config.radius <= 0.25 ? " · square" : config.radius >= 1.1 ? " · round" : ""}
                </span>
              </div>
              <input
                type="range"
                min={MIN_RADIUS}
                max={MAX_RADIUS}
                step={0.1}
                value={config.radius}
                onChange={(e) => patch({ radius: Number(e.target.value) })}
                aria-label="Corner radius"
                className="mt-2 w-full accent-[var(--ember-500)]"
              />
            </div>

            {/* Contrast readout */}
            <div className="mt-4 space-y-1 rounded-[var(--radius-sm)] border border-[var(--border)] p-2.5">
              <ContrastRow label="Body text on background" ratio={contrastRatio(foreground, background)} />
              <ContrastRow label="Accent tint on background" ratio={contrastRatio(accentTint, background)} />
              <ContrastRow label="Button label on accent" ratio={contrastRatio("#ffffff", accent)} />
            </div>

            {status ? (
              <p
                className={`mt-3 text-xs ${
                  status.kind === "error"
                    ? "text-[var(--danger-text)]"
                    : status.kind === "ok"
                    ? "text-[var(--ok)]"
                    : "text-[var(--muted)]"
                }`}
              >
                {status.text}
              </p>
            ) : null}

            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={saveForMe}
                disabled={!dirty}
                className="btn btn-primary flex-1"
              >
                {dirty ? "Save for me" : "Saved"}
              </button>
              <button type="button" onClick={resetToDefault} className="btn btn-ghost">
                Reset
              </button>
            </div>

            <div className="mt-2 flex flex-wrap gap-2">
              {isAdmin === true ? (
                <button
                  type="button"
                  onClick={makeSiteDefault}
                  disabled={busy}
                  className="btn btn-ghost flex-1"
                >
                  {busy ? "Saving…" : "Set as site default"}
                </button>
              ) : null}
              <button type="button" onClick={copyCss} className="btn btn-ghost">
                Copy CSS
              </button>
            </div>

            <p className="mt-3 text-[11px] leading-relaxed text-[var(--muted)]">
              Site default: {themeById(defaults.id).name}
              {defaults.accent ? ` · ${defaults.accent}` : ""} · {defaults.radius.toFixed(1)} rem
              {isAdmin === false ? " — only admins can change it." : ""}
            </p>
          </div>
        </div>
      ) : null}
    </>
  );
}
