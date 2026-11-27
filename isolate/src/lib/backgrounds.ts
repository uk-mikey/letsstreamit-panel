/**
 * Changeable backgrounds — shared, PURE module (no server imports) so both the
 * server (root layout, landing pages, station pages, admin API) and pickers can use
 * it. A background is one of: the default flat surface, a curated preset, a
 * custom CSS gradient, or an image URL — plus a dim overlay (0-85%) so text
 * stays readable on photos.
 */

export type BackgroundMode = "default" | "preset" | "gradient" | "image";

export type BackgroundConfig = {
  mode: BackgroundMode;
  preset: string;
  gradient: string;
  image: string;
  dim: number;
};

export type BackgroundCategory = "dj" | "electronic" | "studio" | "ambient";

export type BackgroundPreset = {
  id: string;
  name: string;
  css: string;
  category?: BackgroundCategory;
  description?: string;
};

/**
 * Presets designed for radio stations, DJs, club nights, and studio booths.
 * They are crafted to be visually evocative with translucent layering and
 * subtle textures, readable on both dark and light UI elements.
 */
export const BACKGROUND_PRESETS: BackgroundPreset[] = [
  // --- DJ & Club Booths ---
  {
    id: "club-lasers",
    name: "Club Lasers",
    category: "dj",
    description: "Piercing green & cyan beam cones cutting through night club fog",
    css: "radial-gradient(ellipse at 50% 0%, rgba(0,255,200,0.22) 0%, transparent 55%), radial-gradient(circle at 15% 30%, rgba(57,255,20,0.18) 0%, transparent 45%), radial-gradient(circle at 85% 35%, rgba(0,210,255,0.20) 0%, transparent 45%), linear-gradient(135deg, rgba(10,20,40,0.6) 0%, rgba(5,8,15,0.95) 100%)",
  },
  {
    id: "neon-techno",
    name: "Neon Techno",
    category: "dj",
    description: "Deep acid magenta and electric violet synth pulses",
    css: "radial-gradient(1000px 500px at 20% 10%, rgba(255,0,128,0.24), transparent 60%), radial-gradient(800px 600px at 80% 85%, rgba(120,0,255,0.22), transparent 60%), repeating-linear-gradient(45deg, rgba(255,0,128,0.04) 0px, rgba(255,0,128,0.04) 2px, transparent 2px, transparent 40px)",
  },
  {
    id: "boiler-room",
    name: "Boiler Room",
    category: "dj",
    description: "Dark industrial underground rave wash with warm sodium glow",
    css: "radial-gradient(circle at 50% 20%, rgba(255,140,0,0.25) 0%, transparent 45%), radial-gradient(circle at 20% 80%, rgba(255,60,0,0.15) 0%, transparent 50%), radial-gradient(circle at 80% 70%, rgba(200,50,0,0.12) 0%, transparent 40%), linear-gradient(180deg, rgba(18,12,8,0.85) 0%, rgba(8,6,5,0.98) 100%)",
  },
  {
    id: "vinyl-groove",
    name: "Vinyl Groove",
    category: "dj",
    description: "Concentric turntable vinyl ridges with warm analog amber",
    css: "repeating-radial-gradient(circle at 50% 35%, rgba(255,140,60,0.10) 0px, rgba(255,140,60,0.10) 2px, transparent 2px, transparent 24px), radial-gradient(700px 520px at 70% 25%, rgba(255,106,26,0.22), transparent 60%), radial-gradient(500px 400px at 20% 80%, rgba(255,61,46,0.14), transparent 65%)",
  },
  {
    id: "vu-meters",
    name: "VU Peak",
    category: "dj",
    description: "Retro master output meter ladder from safe green to hot red",
    css: "linear-gradient(180deg, rgba(255,50,50,0.20) 0%, rgba(255,180,0,0.15) 25%, rgba(40,220,100,0.18) 60%, transparent 100%), repeating-linear-gradient(0deg, rgba(255,255,255,0.04) 0px, rgba(255,255,255,0.04) 1px, transparent 1px, transparent 16px)",
  },
  {
    id: "bass-drop",
    name: "Bass Drop",
    category: "dj",
    description: "Deep sub-bass shockwaves with ultraviolet neon aura",
    css: "radial-gradient(ellipse at 50% 50%, rgba(138,43,226,0.30) 0%, rgba(75,0,130,0.18) 45%, transparent 75%), radial-gradient(circle at 50% 50%, rgba(0,255,255,0.12) 0%, transparent 35%)",
  },

  // --- Studio & Broadcasting ---
  {
    id: "ember-aurora",
    name: "Ember Aurora",
    category: "studio",
    description: "Warm radiant fire orange glow, LetsStreamIt signature",
    css: "radial-gradient(1100px 650px at 12% -10%, rgba(255,106,26,0.22), transparent 62%), radial-gradient(900px 520px at 92% 8%, rgba(255,61,46,0.18), transparent 60%), radial-gradient(700px 500px at 50% 110%, rgba(240,78,14,0.14), transparent 65%)",
  },
  {
    id: "onair-sunset",
    name: "On-Air Sunset",
    category: "studio",
    description: "Golden hour broadcast studio glass wash",
    css: "linear-gradient(165deg, rgba(240,78,14,0.32) 0%, rgba(255,61,46,0.18) 42%, transparent 85%), radial-gradient(600px 400px at 15% 80%, rgba(255,180,50,0.15), transparent 60%)",
  },
  {
    id: "studio-grid",
    name: "Studio Grid",
    category: "studio",
    description: "Modular synth matrix and acoustic treatment tiles",
    css: "repeating-linear-gradient(0deg, rgba(134,144,160,0.12) 0px, rgba(134,144,160,0.12) 1px, transparent 1px, transparent 48px), repeating-linear-gradient(90deg, rgba(134,144,160,0.12) 0px, rgba(134,144,160,0.12) 1px, transparent 1px, transparent 48px)",
  },
  {
    id: "signal-bars",
    name: "Signal Spectrum",
    category: "studio",
    description: "Broadcast frequency bands and stereo EQ column strips",
    css: "repeating-linear-gradient(90deg, rgba(255,106,26,0.15) 0px, rgba(255,106,26,0.15) 8px, transparent 8px, transparent 32px), linear-gradient(180deg, rgba(255,61,46,0.15) 0%, transparent 70%)",
  },
  {
    id: "blue-hour",
    name: "Blue Hour FM",
    category: "studio",
    description: "Late night quiet storm studio atmosphere",
    css: "linear-gradient(180deg, rgba(43,84,160,0.28) 0%, rgba(20,34,58,0.12) 55%, transparent 90%), radial-gradient(760px 460px at 85% 95%, rgba(62,207,142,0.14), transparent 60%)",
  },

  // --- Electronic & Synth ---
  {
    id: "cyberpunk-drive",
    name: "Cyberpunk Drive",
    category: "electronic",
    description: "Synthwave grid sunset with neon magenta horizon",
    css: "linear-gradient(180deg, rgba(30,10,60,0.7) 0%, rgba(10,5,25,0.95) 100%), radial-gradient(circle at 50% 60%, rgba(255,0,128,0.25) 0%, transparent 50%), repeating-linear-gradient(90deg, rgba(0,255,255,0.06) 0px, rgba(0,255,255,0.06) 1px, transparent 1px, transparent 40px)",
  },
  {
    id: "deep-house",
    name: "Deep House",
    category: "electronic",
    description: "Velvet teal & sapphire sub-bass ambiance for chilled sets",
    css: "radial-gradient(800px 500px at 15% 15%, rgba(0,180,216,0.22), transparent 60%), radial-gradient(900px 600px at 85% 80%, rgba(114,9,183,0.20), transparent 60%), linear-gradient(180deg, rgba(5,15,30,0.5) 0%, transparent 100%)",
  },
  {
    id: "analog-tape",
    name: "Analog Warmth",
    category: "electronic",
    description: "Warm reel-to-reel tape saturation and amber glow",
    css: "radial-gradient(circle at 75% 25%, rgba(245,158,11,0.22) 0%, transparent 55%), radial-gradient(circle at 25% 75%, rgba(180,83,9,0.18) 0%, transparent 50%), linear-gradient(135deg, rgba(40,25,15,0.4) 0%, transparent 100%)",
  },

  // --- Ambient & Chill ---
  {
    id: "forest-signal",
    name: "Forest Signal",
    category: "ambient",
    description: "Emerald organic radio waves and dawn atmosphere",
    css: "radial-gradient(950px 560px at 88% -12%, rgba(62,207,142,0.22), transparent 62%), radial-gradient(700px 420px at 5% 95%, rgba(62,207,142,0.14), transparent 60%)",
  },
  {
    id: "heat-map",
    name: "Heat Wave",
    category: "ambient",
    description: "High-energy festival crowd thermal signature",
    css: "radial-gradient(600px 400px at 20% 20%, rgba(255,138,61,0.22), transparent 60%), radial-gradient(700px 500px at 80% 70%, rgba(240,78,14,0.20), transparent 60%), radial-gradient(500px 400px at 55% 100%, rgba(255,61,46,0.16), transparent 60%)",
  },
];

export const DEFAULT_BACKGROUND: BackgroundConfig = {
  mode: "default",
  preset: "ember-aurora",
  gradient: "",
  image: "",
  dim: 35,
};

/** Look up a preset by id, returning undefined if unknown. */
export function findPreset(id: string | null | undefined): BackgroundPreset | undefined {
  if (!id) return undefined;
  return BACKGROUND_PRESETS.find((p) => p.id === id);
}

/** A CSS gradient is allowed; anything executable or able to pull a URL is not. */
function safeGradient(value: unknown): string {
  if (typeof value !== "string") return "";
  const v = value.trim().slice(0, 400);
  if (!/^(linear|radial|conic)-gradient\(/i.test(v)) return "";
  if (/[;<>\\]/.test(v) || /url\(/i.test(v) || /expression/i.test(v)) return "";
  return v;
}

/** Absolute http(s) URLs or same-origin paths only (no protocol-relative, no data:, no javascript:). */
function safeImage(value: unknown): string {
  if (typeof value !== "string") return "";
  const v = value.trim().slice(0, 500);
  if (/^https?:\/\/[^\s"'<>\\]+$/i.test(v)) return v;
  if (/^\/(?!\/)[^\s"'<>\\]*$/.test(v)) return v;
  return "";
}

/** Merge untrusted input over the defaults, keeping only sane values. */
export function sanitizeBackground(input: unknown): BackgroundConfig {
  const raw = (input ?? {}) as Record<string, unknown>;
  const mode: BackgroundMode =
    raw.mode === "preset" || raw.mode === "gradient" || raw.mode === "image"
      ? raw.mode
      : "default";
  const preset =
    typeof raw.preset === "string" && BACKGROUND_PRESETS.some((p) => p.id === raw.preset)
      ? raw.preset
      : DEFAULT_BACKGROUND.preset;
  const gradient = safeGradient(raw.gradient);
  const image = safeImage(raw.image);
  const dimRaw = Number(raw.dim);
  const dim = Number.isFinite(dimRaw)
    ? Math.min(85, Math.max(0, Math.round(dimRaw)))
    : DEFAULT_BACKGROUND.dim;
  // Degrade to the flat default when the chosen source turned out unusable.
  const finalMode =
    (mode === "gradient" && !gradient) || (mode === "image" && !image) ? "default" : mode;
  return { mode: finalMode, preset, gradient, image, dim };
}

/**
 * CSS `background-image` value for the config, dim overlay composited on top,
 * or null when the background is the flat default (render no layer at all).
 */
export function backgroundCss(cfg: BackgroundConfig): string | null {
  if (!cfg) return null;
  let base: string | null = null;
  if (cfg.mode === "preset") {
    base = BACKGROUND_PRESETS.find((p) => p.id === cfg.preset)?.css ?? null;
  } else if (cfg.mode === "gradient") {
    base = cfg.gradient || null;
  } else if (cfg.mode === "image") {
    base = `url("${cfg.image}")`;
  }
  if (!base) return null;
  if (cfg.dim > 0) {
    const a = (cfg.dim / 100).toFixed(2);
    base = `linear-gradient(rgba(6,8,11,${a}), rgba(6,8,11,${a})), ${base}`;
  }
  return base;
}
