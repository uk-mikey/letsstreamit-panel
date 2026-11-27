"use client";

import { useState, type ReactNode } from "react";
import {
  DEFAULT_ACCENT,
  DEFAULT_RADIUS,
  DEFAULT_THEME_ID,
  normalizeHex,
  parseThemeConfig,
  themeById,
  themeSwatch,
  type ThemeConfig,
} from "@/lib/themes";

export function Logo({ size = 26 }: { size?: number }) {
  // Matches letsstreamit.com: #ff4d2e rounded square with a soft glow,
  // white radio-tower glyph, plain bold wordmark.
  const box = size + 10; // 36px square at the default size
  const icon = Math.round(box * 0.55); // 20px icon at the default size
  return (
    <span className="inline-flex items-center gap-2.5">
      <span
        aria-hidden
        className="grid place-items-center rounded-xl"
        style={{
          width: box,
          height: box,
          background: "#ff4d2e",
          boxShadow: "0 0 30px rgba(255,77,46,.28)",
        }}
      >
        <svg
          width={icon}
          height={icon}
          viewBox="0 0 24 24"
          fill="none"
          stroke="#fff"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M4.9 16.1C1 12.2 1 5.8 4.9 1.9" />
          <path d="M7.8 4.7a6.14 6.14 0 0 0-.8 7.5" />
          <circle cx="12" cy="9" r="2" />
          <path d="M16.2 4.8c2 2 2.26 5.39 2.8 6.2" />
          <path d="m16.2 13.2.8 3" />
          <path d="m19.1 12.9.6 1.9" />
          <path d="M12 13v8" />
          <path d="M8 21h8" />
        </svg>
      </span>
      <span className="text-lg font-bold tracking-tight">LetsStreamIt</span>
    </span>
  );
}

export function StatusBadge({ status, autodj }: { status: string; autodj?: boolean }) {
  if (status === "running") {
    return (
      <span className="badge badge-live">
        <span className="onair-dot" /> On Air
      </span>
    );
  }
  if (status === "error") return <span className="badge badge-error">Error</span>;
  if (status === "starting") return <span className="badge badge-ember">Starting…</span>;
  return (
    <span className="badge badge-stopped">
      Off Air{autodj ? " · AutoDJ ready" : ""}
    </span>
  );
}

/**
 * A station's public page palette at a glance: its theme surface plus the
 * accent it paints. Stations without a preset render the station default —
 * the classic dark page in their own accent color.
 */
export function StationThemeBadge({ theme, accent }: { theme: string | null; accent: string }) {
  const chosen = parseThemeConfig(theme);
  const config: ThemeConfig = chosen ?? {
    id: DEFAULT_THEME_ID,
    accent: normalizeHex(accent) ?? DEFAULT_ACCENT,
    radius: DEFAULT_RADIUS,
  };
  const swatch = themeSwatch(config);
  const preset = themeById(config.id);
  const label = chosen ? preset.name : "Default";
  const title = chosen
    ? `Public page theme: ${preset.name} · accent ${swatch.accent}`
    : `Station default: classic dark public pages with the accent ${swatch.accent}`;

  return (
    <span
      title={title}
      className="inline-flex items-center gap-1.5 rounded-full border border-edge px-2 py-0.5 text-[10px] font-semibold text-muted"
    >
      <span aria-hidden className="flex items-center gap-1">
        <span
          className="h-2.5 w-2.5 rounded-full border border-edge-strong"
          style={{ background: swatch.background }}
        />
        <span
          className="h-2.5 w-2.5 rounded-full border border-edge-strong"
          style={{ background: swatch.accent }}
        />
      </span>
      {label}
    </span>
  );
}

/**
 * Copy text to the clipboard. `navigator.clipboard` is unavailable on plain-HTTP
 * origins (common for self-hosted panels), so fall back to a hidden textarea
 * with `execCommand("copy")`. Resolves true only when the text was copied.
 */
async function copyToClipboard(value: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    /* fall through to the legacy path */
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = value;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "-1000px";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, value.length);
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export function CopyButton({ value, label = "Copy" }: { value: string; label?: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  return (
    <button
      type="button"
      className="btn btn-ghost !py-1 !px-2 !text-xs"
      onClick={async () => {
        setState(await copyToClipboard(value) ? "copied" : "failed");
        setTimeout(() => setState("idle"), 1500);
      }}
    >
      {state === "copied" ? "Copied ✓" : state === "failed" ? "Copy failed" : label}
    </button>
  );
}

export function Field({
  label,
  hint,
  children,
}: {
  label: ReactNode;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <label className="block space-y-1.5">
      <span className="text-sm font-medium text-muted">{label}</span>
      {children}
      {hint ? <span className="block text-xs text-muted">{hint}</span> : null}
    </label>
  );
}

export function Alert({ kind = "error", children }: { kind?: "error" | "ok"; children: ReactNode }) {
  const cls =
    kind === "ok"
      ? "border-ok/40 bg-ok/10 text-ok"
      : "border-flame/40 bg-flame/10 text-[#ff8a80]";
  return (
    <div className={`rounded-lg border px-3 py-2 text-sm ${cls}`}>{children}</div>
  );
}
