/**
 * Theme engine.
 *
 * The panel's look is driven entirely by CSS custom properties (see
 * `src/app/globals.css`). This module is the single source of truth for what
 * those properties *can* be: a set of built-in presets, plus a small colour
 * engine that derives a coherent, accessible accent ramp (ember-400/500/600,
 * flame, on-air) from any accent the user picks, and a radius scale.
 *
 * Nothing here touches the database, React or the DOM — it only produces plain
 * objects of CSS custom properties. Callers decide where to apply them:
 *  - the root layout renders them on <html> (site default + visitor choice),
 *  - a station's public page renders them on its wrapper (station accent).
 *
 * Every emitted value is validated: configs may arrive from a cookie, a POST
 * body or a settings row, so `normalizeThemeConfig` is the only way in.
 */

export type ThemeMode = "dark" | "light";

/** CSS custom property names (without the leading `--`) the engine manages. */
export const THEME_VAR_NAMES = [
  "background",
  "background-raised",
  "background-panel",
  "border",
  "border-strong",
  "foreground",
  "muted",
  "ember-400",
  "ember-500",
  "ember-600",
  "flame-500",
  "on-air",
  "ok",
  "placeholder",
  "scrollbar",
  "scrollbar-hover",
  "live-text",
  "danger-text",
  "radius",
  "radius-sm",
] as const;

export type ThemeVarName = (typeof THEME_VAR_NAMES)[number];
export type ThemeVars = Partial<Record<ThemeVarName, string>>;

export type ThemePreset = {
  id: string;
  name: string;
  description: string;
  mode: ThemeMode;
  /** Accent that drives the ember/flame/on-air ramp when the user hasn't picked one. */
  accent: string;
  /** Corner rounding in rem — 0 is square, 1.4 is very round. */
  radius: number;
  /** Surface + status colours (the accent ramp is derived unless overridden). */
  tokens: ThemeVars;
  /**
   * Exact accent values, used by the two shipped palettes so the default
   * appearance stays byte-for-byte identical to the hand-written CSS.
   */
  accentTokens?: ThemeVars;
};

/** The theme a fresh install (and any unparsable config) falls back to. */
export const DEFAULT_THEME_ID = "ember-dark";
export const DEFAULT_ACCENT = "#ff6a1a";
export const DEFAULT_RADIUS = 0.9;
export const MIN_RADIUS = 0;
export const MAX_RADIUS = 1.4;

export type ThemeConfig = {
  id: string;
  /** null → use the preset's own accent. */
  accent: string | null;
  radius: number;
};

export const DEFAULT_THEME_CONFIG: ThemeConfig = {
  id: DEFAULT_THEME_ID,
  accent: null,
  radius: DEFAULT_RADIUS,
};

/* ---------------------------------------------------------------------------
 * Colour maths — deterministic, dependency-free, no colour library needed.
 * ------------------------------------------------------------------------ */

const HEX_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

export function isHexColor(value: unknown): value is string {
  return typeof value === "string" && HEX_RE.test(value.trim());
}

/** Normalise any accepted hex form to lowercase `#rrggbb`. */
export function normalizeHex(value: unknown): string | null {
  if (!isHexColor(value)) return null;
  const raw = value.trim().toLowerCase();
  if (raw.length === 7) return raw;
  return `#${raw[1]}${raw[1]}${raw[2]}${raw[2]}${raw[3]}${raw[3]}`;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

function hexToRgb(hex: string): [number, number, number] | null {
  const norm = normalizeHex(hex);
  if (!norm) return null;
  return [
    parseInt(norm.slice(1, 3), 16),
    parseInt(norm.slice(3, 5), 16),
    parseInt(norm.slice(5, 7), 16),
  ];
}

function rgbToHex(r: number, g: number, b: number): string {
  const part = (v: number) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, "0");
  return `#${part(r)}${part(g)}${part(b)}`;
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
  else if (max === gn) h = ((bn - rn) / d + 2) / 6;
  else h = ((rn - gn) / d + 4) / 6;
  return [h * 360, s, l];
}

function hslToHex(h: number, s: number, l: number): string {
  const hue = ((h % 360) + 360) % 360;
  const sat = clamp(s, 0, 1);
  const lum = clamp(l, 0, 1);
  if (sat === 0) {
    const v = lum * 255;
    return rgbToHex(v, v, v);
  }
  const q = lum < 0.5 ? lum * (1 + sat) : lum + sat - lum * sat;
  const p = 2 * lum - q;
  const channel = (t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  return rgbToHex(
    channel(hue / 360 + 1 / 3) * 255,
    channel(hue / 360) * 255,
    channel(hue / 360 - 1 / 3) * 255
  );
}

function withLightness(hex: string, l: number): string {
  const rgb = hexToRgb(hex);
  if (!rgb) return hex;
  const [h, s] = rgbToHsl(rgb[0], rgb[1], rgb[2]);
  return hslToHex(h, s, l);
}

function lightnessOf(hex: string): number {
  const rgb = hexToRgb(hex);
  if (!rgb) return 0.5;
  return rgbToHsl(rgb[0], rgb[1], rgb[2])[2];
}

/** Rotate the hue — used to pair the primary accent with a gradient partner. */
export function shiftHue(hex: string, degrees: number): string {
  const rgb = hexToRgb(hex);
  if (!rgb) return hex;
  const [h, s, l] = rgbToHsl(rgb[0], rgb[1], rgb[2]);
  return hslToHex(h + degrees, s, l);
}

/** Move toward black by `amount` (0–1 of the remaining lightness). */
export function darken(hex: string, amount: number): string {
  const l = lightnessOf(hex);
  return withLightness(hex, l - l * clamp(amount, 0, 1));
}

/** Move toward white by `amount` (0–1 of the remaining headroom). */
export function lighten(hex: string, amount: number): string {
  const l = lightnessOf(hex);
  return withLightness(hex, l + (1 - l) * clamp(amount, 0, 1));
}

/* ---------------------------------------------------------------------------
 * Contrast — used to keep derived accents readable and to warn in the studio.
 * ------------------------------------------------------------------------ */

function channelLuminance(v: number): number {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(hex: string): number {
  const rgb = hexToRgb(hex);
  if (!rgb) return 0;
  return (
    0.2126 * channelLuminance(rgb[0]) +
    0.7152 * channelLuminance(rgb[1]) +
    0.0722 * channelLuminance(rgb[2])
  );
}

/** WCAG contrast ratio, 1 (identical) … 21 (black on white). */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

/* ---------------------------------------------------------------------------
 * Presets
 * ------------------------------------------------------------------------ */

/** Surface/status tokens currently hard-coded in :root (dark baseline). */
const DARK_SURFACES: ThemeVars = {
  background: "#0b0d10",
  "background-raised": "#12151a",
  "background-panel": "#171b21",
  border: "#262b33",
  "border-strong": "#343b46",
  foreground: "#eceef2",
  muted: "#9aa3b2",
  ok: "#3ecf8e",
  placeholder: "#6b7382",
  scrollbar: "#2c323b",
  "scrollbar-hover": "#3a414d",
  "live-text": "#ff6a5e",
  "danger-text": "#ff8a80",
};

const DARK_ACCENTS: ThemeVars = {
  "ember-400": "#ff8a3d",
  "ember-500": "#ff6a1a",
  "ember-600": "#f04e0e",
  "flame-500": "#ff3d2e",
  "on-air": "#ff3d2e",
};

/** Surface/status tokens currently hard-coded in :root[data-theme="light"]. */
const LIGHT_SURFACES: ThemeVars = {
  background: "#f5f6f8",
  "background-raised": "#ffffff",
  "background-panel": "#ffffff",
  border: "#e2e5ea",
  "border-strong": "#c9ced6",
  foreground: "#14171c",
  muted: "#59616e",
  ok: "#0f9d63",
  placeholder: "#8b93a0",
  scrollbar: "#ccd1d8",
  "scrollbar-hover": "#aab1bb",
  "live-text": "#cf2e2e",
  "danger-text": "#c62828",
};

const LIGHT_ACCENTS: ThemeVars = {
  "ember-400": "#d9600f",
  "ember-500": "#e85a0c",
  "ember-600": "#c94908",
  "flame-500": "#e0341f",
  "on-air": "#e5342a",
};

export const THEMES: ThemePreset[] = [
  {
    id: "ember-dark",
    name: "Ember Dark",
    description: "The shipped LetsStreamIt look — near-black surfaces, ember orange.",
    mode: "dark",
    accent: DEFAULT_ACCENT,
    radius: 0.9,
    tokens: DARK_SURFACES,
    accentTokens: DARK_ACCENTS,
  },
  {
    id: "ember-light",
    name: "Ember Light",
    description: "Bright surfaces with the ember accent deepened for contrast.",
    mode: "light",
    accent: "#e85a0c",
    radius: 0.9,
    tokens: LIGHT_SURFACES,
    accentTokens: LIGHT_ACCENTS,
  },
  {
    id: "midnight",
    name: "Midnight",
    description: "Deep navy panels with a cool blue accent.",
    mode: "dark",
    accent: "#5b8cff",
    radius: 0.9,
    tokens: {
      background: "#080b16",
      "background-raised": "#0e1424",
      "background-panel": "#131a2c",
      border: "#232c44",
      "border-strong": "#323d5c",
      foreground: "#e8ecf8",
      muted: "#93a0bd",
      ok: "#3ecf8e",
      placeholder: "#68749a",
      scrollbar: "#26304a",
      "scrollbar-hover": "#35415f",
      "live-text": "#ff7b7b",
      "danger-text": "#ff8f8f",
    },
  },
  {
    id: "carbon",
    name: "Carbon",
    description: "Neutral graphite with a cyan accent for a hardware-panel feel.",
    mode: "dark",
    accent: "#22d3ee",
    radius: 0.5,
    tokens: {
      background: "#0a0a0b",
      "background-raised": "#131315",
      "background-panel": "#18181b",
      border: "#27272a",
      "border-strong": "#3f3f46",
      foreground: "#f4f4f5",
      muted: "#a1a1aa",
      ok: "#34d399",
      placeholder: "#71717a",
      scrollbar: "#2b2b30",
      "scrollbar-hover": "#3b3b42",
      "live-text": "#fb7185",
      "danger-text": "#fca5a5",
    },
  },
  {
    id: "forest",
    name: "Forest",
    description: "Mossy greens and charcoal — easy on the eyes for long shifts.",
    mode: "dark",
    accent: "#6ee7a0",
    radius: 0.9,
    tokens: {
      background: "#080d0a",
      "background-raised": "#0f1712",
      "background-panel": "#141f18",
      border: "#243329",
      "border-strong": "#33473a",
      foreground: "#e9f2ec",
      muted: "#96ab9e",
      ok: "#6ee7a0",
      placeholder: "#5f7568",
      scrollbar: "#25332a",
      "scrollbar-hover": "#334437",
      "live-text": "#fca5a5",
      "danger-text": "#fca5a5",
    },
  },
  {
    id: "sunset",
    name: "Sunset",
    description: "Plum panels with a rose accent — a warm late-night studio.",
    mode: "dark",
    accent: "#fb7185",
    radius: 1.1,
    tokens: {
      background: "#0d0810",
      "background-raised": "#170f1c",
      "background-panel": "#1e1424",
      border: "#322138",
      "border-strong": "#463050",
      foreground: "#f6ecf8",
      muted: "#b498bd",
      ok: "#4ade80",
      placeholder: "#7b6486",
      scrollbar: "#33223a",
      "scrollbar-hover": "#452e4d",
      "live-text": "#fda4af",
      "danger-text": "#fda4af",
    },
  },
  {
    id: "paper",
    name: "Paper",
    description: "Clean light theme with warm greys for daylight studios.",
    mode: "light",
    accent: "#c2410c",
    radius: 0.4,
    tokens: {
      background: "#f7f6f3",
      "background-raised": "#ffffff",
      "background-panel": "#ffffff",
      border: "#e5e2dc",
      "border-strong": "#cdc8bf",
      foreground: "#1b1a17",
      muted: "#5f5b53",
      ok: "#0f9d63",
      placeholder: "#8c877d",
      scrollbar: "#d6d2c9",
      "scrollbar-hover": "#bdb8ad",
      "live-text": "#c62828",
      "danger-text": "#b91c1c",
    },
  },
  {
    id: "contrast",
    name: "High Contrast",
    description: "Maximum legibility: pure black, hard edges, vivid accents.",
    mode: "dark",
    accent: "#ffd400",
    radius: 0,
    tokens: {
      background: "#000000",
      "background-raised": "#101010",
      "background-panel": "#141414",
      border: "#5a5a5a",
      "border-strong": "#8a8a8a",
      foreground: "#ffffff",
      muted: "#d4d4d4",
      ok: "#4ade80",
      placeholder: "#b0b0b0",
      scrollbar: "#4a4a4a",
      "scrollbar-hover": "#6b6b6b",
      "live-text": "#ff9d9d",
      "danger-text": "#ffb4b4",
    },
  },
  {
    id: "ocean",
    name: "Ocean",
    description: "Deep sea surfaces with a bright sky accent — cool without going navy.",
    mode: "dark",
    accent: "#38bdf8",
    radius: 0.9,
    tokens: {
      background: "#06121a",
      "background-raised": "#0a1c26",
      "background-panel": "#0e2431",
      border: "#1b3a4a",
      "border-strong": "#2a4f63",
      foreground: "#e6f4fb",
      muted: "#93b3c4",
      ok: "#34d399",
      placeholder: "#5f8194",
      scrollbar: "#163240",
      "scrollbar-hover": "#214555",
      "live-text": "#ff8f8f",
      "danger-text": "#ffa3a3",
    },
  },
  {
    id: "grape",
    name: "Grape",
    description: "Violet panels and a bright lilac accent — a studio after dark.",
    mode: "dark",
    accent: "#c084fc",
    radius: 1.2,
    tokens: {
      background: "#0d0918",
      "background-raised": "#151022",
      "background-panel": "#1b1430",
      border: "#2f2450",
      "border-strong": "#443566",
      foreground: "#f1eafd",
      muted: "#b4a4cc",
      ok: "#4ade80",
      placeholder: "#7b6a99",
      scrollbar: "#2a2046",
      "scrollbar-hover": "#3b2d5c",
      "live-text": "#fda4af",
      "danger-text": "#fda4af",
    },
  },
  {
    id: "terminal",
    name: "Terminal",
    description: "Phosphor green on near-black with square corners — the console look.",
    mode: "dark",
    accent: "#22c55e",
    radius: 0,
    tokens: {
      background: "#040704",
      "background-raised": "#081008",
      "background-panel": "#0b150b",
      border: "#17301b",
      "border-strong": "#234a29",
      foreground: "#d7ffd9",
      muted: "#86a88b",
      ok: "#22c55e",
      placeholder: "#4f7457",
      scrollbar: "#142a18",
      "scrollbar-hover": "#1e3f24",
      "live-text": "#ff9b9b",
      "danger-text": "#ffb0b0",
    },
  },
  {
    id: "slate",
    name: "Slate",
    description: "Cool grey light surfaces with a confident blue accent.",
    mode: "light",
    accent: "#1d4ed8",
    radius: 0.6,
    tokens: {
      background: "#f2f4f7",
      "background-raised": "#ffffff",
      "background-panel": "#ffffff",
      border: "#dfe3ea",
      "border-strong": "#c3cad6",
      foreground: "#141a24",
      muted: "#525e6f",
      ok: "#0f9d63",
      placeholder: "#7c8797",
      scrollbar: "#d5dae2",
      "scrollbar-hover": "#bcc3ce",
      "live-text": "#c62828",
      "danger-text": "#b91c1c",
    },
  },
  {
    id: "sand",
    name: "Sand",
    description: "Warm, paper-like light theme with a deep teal accent.",
    mode: "light",
    accent: "#0f766e",
    radius: 0.5,
    tokens: {
      background: "#faf6ee",
      "background-raised": "#ffffff",
      "background-panel": "#fffdf8",
      border: "#e8dfcd",
      "border-strong": "#d3c6ac",
      foreground: "#211d15",
      muted: "#5f584a",
      ok: "#0f7a5a",
      placeholder: "#8f8571",
      scrollbar: "#ded3bd",
      "scrollbar-hover": "#c8bba1",
      "live-text": "#b3261e",
      "danger-text": "#a01f1a",
    },
  },
  {
    id: "coffee",
    name: "Coffee",
    description: "Espresso-brown surfaces with a caramel accent for late-night booths.",
    mode: "dark",
    accent: "#e8a33c",
    radius: 0.8,
    tokens: {
      background: "#100c08",
      "background-raised": "#19120d",
      "background-panel": "#201711",
      border: "#34271d",
      "border-strong": "#4a382a",
      foreground: "#f5eee7",
      muted: "#c0aa98",
      ok: "#4ade80",
      placeholder: "#8f7866",
      scrollbar: "#33261c",
      "scrollbar-hover": "#463528",
      "live-text": "#ff9e8f",
      "danger-text": "#ffb0a3",
    },
  },
  {
    id: "neon",
    name: "Neon",
    description: "Near-black panels and an electric magenta accent for a club look.",
    mode: "dark",
    accent: "#e879f9",
    radius: 0.5,
    tokens: {
      background: "#07060b",
      "background-raised": "#100d18",
      "background-panel": "#160f22",
      border: "#2b1e3d",
      "border-strong": "#422d5c",
      foreground: "#f6efff",
      muted: "#b9a8cc",
      ok: "#4ade80",
      placeholder: "#7e6b96",
      scrollbar: "#261a35",
      "scrollbar-hover": "#38264c",
      "live-text": "#ff8ac4",
      "danger-text": "#ffa1d0",
    },
  },
  {
    id: "rosewood",
    name: "Rosewood",
    description: "Deep burgundy surfaces with a warm terracotta accent.",
    mode: "dark",
    accent: "#e76f51",
    radius: 0.7,
    tokens: {
      background: "#12080a",
      "background-raised": "#1c0e12",
      "background-panel": "#241218",
      border: "#3d2029",
      "border-strong": "#57303b",
      foreground: "#fbedf0",
      muted: "#c9a1aa",
      ok: "#4ade80",
      placeholder: "#92707a",
      scrollbar: "#351c24",
      "scrollbar-hover": "#4a2933",
      "live-text": "#ff9ca8",
      "danger-text": "#ffb3bd",
    },
  },
  {
    id: "sakura",
    name: "Sakura",
    description: "Soft blush light surfaces with a deep rose accent.",
    mode: "light",
    accent: "#be185d",
    radius: 1,
    tokens: {
      background: "#fdf4f6",
      "background-raised": "#ffffff",
      "background-panel": "#fffafb",
      border: "#f0dce2",
      "border-strong": "#ddbcc7",
      foreground: "#241419",
      muted: "#6d4f5a",
      ok: "#0f7a5a",
      placeholder: "#94757f",
      scrollbar: "#e6ccd4",
      "scrollbar-hover": "#d2b0bb",
      "live-text": "#b3261e",
      "danger-text": "#a01f1a",
    },
  },
  {
    id: "mint",
    name: "Mint",
    description: "Fresh mint-tinted light surfaces with an emerald accent.",
    mode: "light",
    accent: "#15803d",
    radius: 0.7,
    tokens: {
      background: "#f2faf6",
      "background-raised": "#ffffff",
      "background-panel": "#f8fffb",
      border: "#d9ece2",
      "border-strong": "#bcd9cb",
      foreground: "#10231b",
      muted: "#4d6b5e",
      ok: "#0f7a5a",
      placeholder: "#769486",
      scrollbar: "#cfe5da",
      "scrollbar-hover": "#b3d1c2",
      "live-text": "#b3261e",
      "danger-text": "#a01f1a",
    },
  },
];

const THEME_INDEX = new Map(THEMES.map((t) => [t.id, t]));

export function themeById(id: string | null | undefined): ThemePreset {
  return THEME_INDEX.get(String(id ?? "")) ?? THEME_INDEX.get(DEFAULT_THEME_ID)!;
}

export function isThemeId(id: unknown): id is string {
  return typeof id === "string" && THEME_INDEX.has(id);
}

export function themeIds(): string[] {
  return THEMES.map((t) => t.id);
}

/* ---------------------------------------------------------------------------
 * Accent ramp
 * ------------------------------------------------------------------------ */

/**
 * Derive the five accent tokens from one colour.
 *
 * Two accessibility guarantees are enforced by construction, because the CSS
 * `--ember-500`/`--flame-500` pair carries **white** text on buttons:
 *   1. `ember-500` is darkened until it passes 4.5:1 against white, so button
 *      labels stay legible for pale accents (yellow, mint, pink).
 *   2. `ember-400` is the tint used for text/icons *on the surface*, so it is
 *      adjusted until it passes 4.5:1 against the theme's background.
 * The result is a coherent ramp (300/400/500/600-ish) rather than a raw accent.
 */
export function accentRamp(accent: string, mode: ThemeMode): Required<Pick<
  ThemeVars,
  "ember-400" | "ember-500" | "ember-600" | "flame-500" | "on-air"
>> {
  const base = normalizeHex(accent) ?? DEFAULT_ACCENT;
  const surface = mode === "light" ? LIGHT_SURFACES.background! : DARK_SURFACES.background!;

  let five = base;
  for (let i = 0; i < 24 && contrastRatio(five, "#ffffff") < 4.5; i += 1) {
    five = darken(five, 0.06);
  }

  let four = lighten(five, 0.18);
  for (let i = 0; i < 24 && contrastRatio(four, surface) < 4.5; i += 1) {
    four = darken(four, 0.06);
  }

  const six = darken(five, 0.12);
  // Gradient partner: a warmer neighbouring hue, kept as legible as `five`.
  let flame = shiftHue(five, 16);
  for (let i = 0; i < 24 && contrastRatio(flame, "#ffffff") < 4.5; i += 1) {
    flame = darken(flame, 0.06);
  }

  return {
    "ember-400": four,
    "ember-500": five,
    "ember-600": six,
    "flame-500": flame,
    "on-air": five,
  };
}

/** Baseline radii as declared in globals.css. */
const RADIUS_VARS = (radius: number): ThemeVars => ({
  radius: `${round(radius, 2)}rem`,
  "radius-sm": `${round(radius * (2 / 3), 2)}rem`,
});

function round(n: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

/* ---------------------------------------------------------------------------
 * Config in / out
 * ------------------------------------------------------------------------ */

/** Sanitise anything claiming to be a theme config. Never throws. */
export function normalizeThemeConfig(input: unknown): ThemeConfig {
  const raw = (input ?? {}) as Record<string, unknown>;
  const id = isThemeId(raw.id) ? raw.id : DEFAULT_THEME_ID;
  const accent = normalizeHex(raw.accent);
  const radiusRaw = typeof raw.radius === "number" ? raw.radius : Number(raw.radius);
  const radius = Number.isFinite(radiusRaw)
    ? clamp(radiusRaw, MIN_RADIUS, MAX_RADIUS)
    : DEFAULT_RADIUS;
  return { id, accent, radius };
}

export function sameThemeConfig(a: ThemeConfig, b: ThemeConfig): boolean {
  return a.id === b.id && a.accent === b.accent && a.radius === b.radius;
}

/**
 * Compact, cookie-safe serialisation. Legacy `lss-theme` values ("light" /
 * "dark") are still understood so an upgrade never resets anyone's choice.
 */
export function serializeThemeConfig(config: ThemeConfig): string {
  return JSON.stringify({
    i: config.id,
    a: config.accent,
    r: round(config.radius, 2),
  });
}

export function parseThemeConfig(value: string | null | undefined): ThemeConfig | null {
  if (!value) return null;
  const raw = value.trim();
  if (!raw) return null;
  if (raw === "light") return { id: "ember-light", accent: null, radius: DEFAULT_RADIUS };
  if (raw === "dark") return { id: DEFAULT_THEME_ID, accent: null, radius: DEFAULT_RADIUS };

  // The studio writes a percent-encoded JSON payload (cookie-safe); whether the
  // reader has already decoded it depends on the layer, so accept both forms.
  const candidates = [raw];
  try {
    const decoded = decodeURIComponent(raw);
    if (decoded !== raw) candidates.push(decoded);
  } catch {
    /* malformed escape — the raw candidate is still tried */
  }

  for (const candidate of candidates) {
    if (!candidate.startsWith("{")) continue;
    try {
      const parsed = JSON.parse(candidate) as Record<string, unknown>;
      return normalizeThemeConfig({
        id: parsed.i ?? parsed.id,
        accent: parsed.a ?? parsed.accent ?? null,
        radius: parsed.r ?? parsed.radius ?? DEFAULT_RADIUS,
      });
    } catch {
      /* try the next candidate */
    }
  }
  return null;
}

/** `lss-theme` holds the visitor's own choice; `lss-theme-default` the admin's. */
export const THEME_COOKIE = "lss-theme";

/* ---------------------------------------------------------------------------
 * Variable emission
 * ------------------------------------------------------------------------ */

/** Every variable a config resolves to, regardless of the CSS baseline. */
export function themeVariables(config: ThemeConfig): ThemeVars {
  const preset = themeById(config.id);
  const accent = config.accent ?? preset.accent;
  const usesPresetAccent = !config.accent || shadowsPresetAccent(config.accent, preset);
  const accents =
    usesPresetAccent && preset.accentTokens
      ? preset.accentTokens
      : accentRamp(accent, preset.mode);
  return {
    ...preset.tokens,
    ...accents,
    ...RADIUS_VARS(config.radius),
  };
}

function shadowsPresetAccent(accent: string, preset: ThemePreset): boolean {
  return normalizeHex(accent) === normalizeHex(preset.accent);
}

function baselineFor(mode: ThemeMode): ThemeVars {
  return mode === "light"
    ? { ...LIGHT_SURFACES, ...LIGHT_ACCENTS, ...RADIUS_VARS(DEFAULT_RADIUS) }
    : { ...DARK_SURFACES, ...DARK_ACCENTS, ...RADIUS_VARS(DEFAULT_RADIUS) };
}

/**
 * Only the variables that differ from the stylesheet's own baseline for that
 * mode. Applying a default config therefore emits nothing at all — the CSS
 * stays the source of truth and the default look is untouched.
 */
export function themeVariableDiff(config: ThemeConfig): ThemeVars {
  const preset = themeById(config.id);
  const baseline = baselineFor(preset.mode);
  const vars = themeVariables(config);
  const out: ThemeVars = {};
  for (const name of THEME_VAR_NAMES) {
    const value = vars[name];
    if (value === undefined) continue;
    if (baseline[name] === value) continue;
    out[name] = value;
  }
  return out;
}

/** `a: b; c: d` — ready for a React `style` attribute or an inline <style>. */
export function themeStyleString(vars: ThemeVars, prefix = "--"): string {
  return Object.entries(vars)
    .map(([name, value]) => `${prefix}${name}: ${value}`)
    .join("; ");
}

/** CSS-vars object for React's `style` prop. */
export function themeStyleObject(vars: ThemeVars): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(vars)) {
    if (value !== undefined) out[`--${name}`] = value;
  }
  return out;
}

/**
 * Apply a config to the live document: mode attributes plus the variable diff.
 * Browser-only (a no-op when called during server rendering) and idempotent —
 * every managed variable is cleared first, so switching between themes never
 * leaves a stale override behind.
 */
export function applyThemeToDocument(config: ThemeConfig): void {
  if (typeof document === "undefined") return;
  const el = document.documentElement;
  const preset = themeById(config.id);
  el.setAttribute("data-theme", preset.mode);
  el.setAttribute("data-theme-id", preset.id);
  for (const name of THEME_VAR_NAMES) el.style.removeProperty(`--${name}`);
  for (const [name, value] of Object.entries(themeVariableDiff(config))) {
    if (value !== undefined) el.style.setProperty(`--${name}`, value);
  }
}

/** `data-theme` value for a preset: drives `color-scheme` and light-mode CSS. */
export function themeModeAttribute(config: ThemeConfig): ThemeMode {
  return themeById(config.id).mode;
}

/** Copy-paste CSS so a theme can be reused in custom stylesheets. */
export function themeExportCss(config: ThemeConfig): string {
  const preset = themeById(config.id);
  const vars = themeVariables(config);
  const body = THEME_VAR_NAMES.filter((n) => vars[n] !== undefined)
    .map((n) => `  --${n}: ${vars[n]};`)
    .join("\n");
  return `/* ${preset.name} · ${preset.mode} · accent ${config.accent ?? preset.accent} */\n:root[data-theme-id="${preset.id}"] {\n${body}\n}`;
}

/* ---------------------------------------------------------------------------
 * Per-station themes
 *
 * Each station may pick its own preset for its public pages. The panel theme
 * (site default + visitor cookie, applied on <html>) still governs the
 * dashboard; a station page layers its own palette on its wrapper, which wins
 * for that subtree.
 * ------------------------------------------------------------------------ */

/** How a station page resolves the palette when the owner picked no preset. */
type StationThemeVariant =
  // Full-bleed hero/embed pages: pin the classic dark look so they render the
  // same whichever panel theme the visitor picked.
  | "immersive"
  // Token-based pages (now playing, episodes, history): inherit the visitor's
  // panel theme and take only the station's accent ramp.
  | "panel";

export type StationTheme = {
  /** Preset in effect — the station's own, or the classic dark default. */
  preset: ThemePreset;
  /** True once the owner picked a preset; false = the station default look. */
  themed: boolean;
  /** `color-scheme` for the wrapper; null → inherit the surrounding page. */
  mode: ThemeMode | null;
  /** Inline custom properties for the page wrapper. */
  vars: ThemeVars;
  /** Derived accent ramp, for components that take one raw colour. */
  ramps: { soft: string; accent: string; deep: string; flame: string; onAir: string };
  /** Resolved surfaces, for bespoke background/gradient layers. */
  surfaces: {
    background: string;
    raised: string;
    panel: string;
    foreground: string;
    muted: string;
    border: string;
  };
};

function stationRamps(vars: ThemeVars, preset: ThemePreset, accent: string): StationTheme["ramps"] {
  const fallback = accentRamp(accent, preset.mode);
  return {
    soft: vars["ember-400"] ?? fallback["ember-400"],
    accent: vars["ember-500"] ?? fallback["ember-500"],
    deep: vars["ember-600"] ?? fallback["ember-600"],
    flame: vars["flame-500"] ?? fallback["flame-500"],
    onAir: vars["on-air"] ?? fallback["on-air"],
  };
}

function stationSurfaces(vars: ThemeVars): StationTheme["surfaces"] {
  return {
    background: vars.background ?? DARK_SURFACES.background!,
    raised: vars["background-raised"] ?? DARK_SURFACES["background-raised"]!,
    panel: vars["background-panel"] ?? DARK_SURFACES["background-panel"]!,
    foreground: vars.foreground ?? DARK_SURFACES.foreground!,
    muted: vars.muted ?? DARK_SURFACES.muted!,
    border: vars.border ?? DARK_SURFACES.border!,
  };
}

/**
 * Resolve a station's public palette from its stored theme (`null`/empty =
 * station default) and its accent colour.
 *
 * A themed station emits its **whole** palette rather than the diff against
 * `:root`, because the wrapper sits inside a document whose own theme may be a
 * different mode — a light preset must not inherit the panel's dark surfaces.
 */
export function stationTheme(
  theme: string | null | undefined,
  accent: string | null | undefined,
  variant: StationThemeVariant = "immersive"
): StationTheme {
  const accentHex = normalizeHex(accent);
  const chosen = parseThemeConfig(theme);

  if (!chosen) {
    const preset = themeById(DEFAULT_THEME_ID);
    if (variant === "panel") {
      // Accent ramp only — the page keeps using the visitor's panel surfaces.
      const vars = accentRamp(accentHex ?? DEFAULT_ACCENT, "dark");
      return {
        preset,
        themed: false,
        mode: null,
        vars,
        ramps: stationRamps(vars, preset, accentHex ?? DEFAULT_ACCENT),
        surfaces: stationSurfaces(vars),
      };
    }
    const config: ThemeConfig = {
      id: DEFAULT_THEME_ID,
      accent: accentHex ?? DEFAULT_ACCENT,
      radius: DEFAULT_RADIUS,
    };
    const vars = themeVariables(config);
    return {
      preset,
      themed: false,
      mode: preset.mode,
      vars,
      ramps: stationRamps(vars, preset, config.accent!),
      surfaces: stationSurfaces(vars),
    };
  }

  const preset = themeById(chosen.id);
  // An unset accent means "the preset's own colour": picking Sunset should look
  // like Sunset. The branding tab offers an explicit "use my accent color"
  // option (and the station's own accent keeps driving the station default in
  // the branch above).
  const config: ThemeConfig = {
    id: preset.id,
    accent: chosen.accent,
    radius: chosen.radius,
  };
  const vars = themeVariables(config);
  return {
    preset,
    themed: true,
    mode: preset.mode,
    vars,
    ramps: stationRamps(vars, preset, config.accent ?? preset.accent),
    surfaces: stationSurfaces(vars),
  };
}

/** React `style` props for a station page wrapper (variables + color-scheme). */
export function stationThemeStyle(theme: StationTheme): Record<string, string> {
  const style = themeStyleObject(theme.vars);
  if (theme.mode) style.colorScheme = theme.mode;
  return style;
}

/** Swatch colours for theme pickers (no DOM access). */
export function themeSwatch(config: ThemeConfig): {
  background: string;
  panel: string;
  accent: string;
  foreground: string;
} {
  const vars = themeVariables(config);
  return {
    background: vars.background ?? DARK_SURFACES.background!,
    panel: vars["background-panel"] ?? DARK_SURFACES["background-panel"]!,
    accent: vars["ember-500"] ?? DEFAULT_ACCENT,
    foreground: vars.foreground ?? DARK_SURFACES.foreground!,
  };
}

/** Accent presets offered next to the colour picker. */
export const ACCENT_PRESETS: string[] = [
  "#ff6a1a",
  "#ff3d2e",
  "#facc15",
  "#4ade80",
  "#22d3ee",
  "#5b8cff",
  "#a855f7",
  "#fb7185",
];
