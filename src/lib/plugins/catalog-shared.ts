/**
 * The plugin store — the pure half.
 *
 * A plugin used to be three things an operator had to know by heart: a folder, a
 * manifest and a module. It is now four, because the fourth is what turns the
 * folder into something a host can *run*: a `catalog.json` beside the manifest
 * that says what the plugin is for in the store (category, tagline, what it
 * does), which settings it has (the form the console draws), and whether it
 * applies to every station or a chosen few.
 *
 * Nothing in this module touches the filesystem, the database or the clock: it is
 * the rules a catalog entry and a saved settings document must satisfy, so the
 * console, the API that saves settings, the dispatcher that applies them and the
 * verify script all agree. `src/lib/plugins/loader.ts` reads the JSON,
 * `src/lib/plugins/registry.ts` holds the live documents, and this file decides
 * what is valid and what "needs setup" means.
 *
 * ## The settings document
 *
 * One JSON document per plugin, stored in `settings` under `plugin_config_<id>`
 * (the same table `plugin_enabled_<id>` uses). It holds one key per declared
 * field plus one reserved key the panel owns:
 *
 * ```json
 * { "webhookUrl": "https://…", "message": "{{artist}} — {{title}}", "stations": ["<station id>"] }
 * ```
 *
 * `stations` is the scope: **empty or absent means every station.** A plugin with
 * a scope only receives events about the stations it lists — which is what "the
 * admin installs a plugin for some of their users" means in practice.
 *
 * ## Why normalisation is strict here and lenient in the manifest
 *
 * A manifest is the author's identity: a bad id is refused outright, because the
 * id becomes a URL and a namespace. Settings are typed by a human in a form, so
 * they are *coerced where that is unambiguous* (a number field accepts "30", a
 * boolean accepts "on") and refused where it is not (a url field that is not a
 * URL, a select value that is not one of the choices). The console never has to
 * guess, and a plugin never reads a value it cannot use.
 */

/** The store's shelves. One plugin belongs to exactly one. */
export const PLUGIN_CATEGORIES = [
  "Announce",
  "Monitoring",
  "Reporting",
  "Listeners",
  "Developer",
] as const;
export type PluginCategory = (typeof PLUGIN_CATEGORIES)[number];

/** What a settings field may be. Mirrors the input the console renders. */
export const PLUGIN_FIELD_TYPES = [
  "text",
  "url",
  "email",
  "textarea",
  "number",
  "select",
  "boolean",
] as const;
export type PluginFieldType = (typeof PLUGIN_FIELD_TYPES)[number];

/** An option in a `select` field (a payload style, a digest frequency, …). */
export type PluginFieldOption = { value: string; label: string };

/**
 * One settings field: the label the form shows, the hint under it, the default a
 * fresh install starts from, and whether the plugin is usable without it.
 */
export type PluginField = {
  /** Config key the plugin reads with `panel.config.get(key)`. */
  key: string;
  label: string;
  type: PluginFieldType;
  hint: string;
  placeholder: string;
  /** True when the plugin cannot work until this is filled — "needs setup". */
  required: boolean;
  /** The value a fresh install gets, so a plugin is sane before it is configured. */
  default: string | number | boolean | null;
  /** Only for `select`. */
  options: PluginFieldOption[];
  /** Only for `number`. */
  min: number | null;
  max: number | null;
};

/** An HTTP endpoint the plugin serves under `/api/plugins/<id>/…`. */
export type PluginCatalogEndpoint = { method: string; path: string; what: string };

/**
 * A plugin's `catalog.json`, sanitised. Everything the store page and the
 * plugin's own page draw comes from here.
 */
export type PluginCatalog = {
  /** One line under the name on the store card. */
  tagline: string;
  category: PluginCategory;
  /** A single emoji, so the store has a wordless cue per plugin. */
  icon: string;
  /** Who it is for — "Every station", "Talk & community radio", … */
  audience: string;
  /** The paragraph on the plugin's own page. */
  what: string;
  /** "How it works", one bullet each. */
  how: string[];
  /**
   * The hooks it registers — declared here as well as in the code, because the
   * store has to describe a plugin *before* it is installed, when nothing has
   * imported its module yet.
   */
  hooks: string[];
  endpoints: PluginCatalogEndpoint[];
  /** When true the console offers a station picker for this plugin. */
  perStation: boolean;
  fields: PluginField[];
  /** False when catalog.json was missing or unusable (the loader says why). */
  declared: boolean;
};

/** A stored settings value: a field value, or the scope list. */
export type PluginConfigValue = string | number | boolean;
export type PluginConfig = Record<string, PluginConfigValue | string[]>;

/** The reserved key inside a settings document: which stations a plugin covers. */
export const CONFIG_SCOPE_KEY = "stations";

/** Bounds, so one plugin cannot turn the settings table into a dumping ground. */
export const MAX_PLUGIN_FIELDS = 20;
export const MAX_FIELD_TEXT = 2000;
export const MAX_FIELD_TEXTAREA = 4000;
export const MAX_SCOPE_STATIONS = 500;

/** Field keys are the plugin's own; the panel reserves `stations` and `_*`. */
const FIELD_KEY = /^[a-zA-Z][a-zA-Z0-9_]{0,39}$/;

function str(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function bool(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const v = value.trim().toLowerCase();
    if (v === "true" || v === "1" || v === "yes" || v === "on") return true;
    if (v === "false" || v === "0" || v === "no" || v === "off") return false;
  }
  return fallback;
}

function finite(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : Number(String(value).trim());
  return Number.isFinite(n) ? n : null;
}

/** A conservative address check — deliberately not a validator library. */
export function looksLikeEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value.trim());
}

/** True for http(s) URLs (the only schemes `panel.fetch` should be handed). */
export function looksLikeUrl(value: string): boolean {
  try {
    const url = new URL(value.trim());
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * A well-formed catalog entry, defaults filled in.
 *
 * Lenient on purpose — a plugin folder that never wrote a `catalog.json` still
 * appears in the console (as a Developer plugin with no settings) instead of
 * vanishing from the screen it is supposed to be manageable from. `declared` is
 * how the console tells the two apart.
 */
export function sanitizeCatalog(raw: unknown): PluginCatalog {
  const empty: PluginCatalog = {
    tagline: "",
    category: "Developer",
    icon: "🧩",
    audience: "",
    what: "",
    how: [],
    hooks: [],
    endpoints: [],
    perStation: false,
    fields: [],
    declared: false,
  };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return empty;
  const c = raw as Record<string, unknown>;

  const category = (PLUGIN_CATEGORIES as readonly string[]).includes(String(c.category))
    ? (c.category as PluginCategory)
    : "Developer";

  const rawFields = Array.isArray(c.fields) ? c.fields : [];
  const fields: PluginField[] = [];
  const seen = new Set<string>();
  for (const entry of rawFields) {
    if (fields.length >= MAX_PLUGIN_FIELDS) break;
    if (!entry || typeof entry !== "object") continue;
    const f = entry as Record<string, unknown>;
    const key = str(f.key, 40);
    // A field the plugin could never read is dropped rather than drawn: a form
    // input that saves a value nothing looks at is worse than no input.
    if (!FIELD_KEY.test(key) || key === CONFIG_SCOPE_KEY || key.startsWith("_")) continue;
    if (seen.has(key)) continue;
    const type = (PLUGIN_FIELD_TYPES as readonly string[]).includes(String(f.type))
      ? (f.type as PluginFieldType)
      : "text";
    const options: PluginFieldOption[] = Array.isArray(f.options)
      ? f.options
          .filter((o): o is Record<string, unknown> => !!o && typeof o === "object")
          .map((o) => ({ value: str(o.value, 60), label: str(o.label, 80) || str(o.value, 60) }))
          .filter((o) => o.value !== "")
          .slice(0, 12)
      : [];
    const min = finite(f.min);
    const max = finite(f.max);
    const fallback =
      type === "boolean" ? false : type === "number" ? 0 : type === "select" ? (options[0]?.value ?? "") : "";
    const rawDefault = f.default;
    const value =
      type === "boolean"
        ? bool(rawDefault, false)
        : type === "number"
          ? (finite(rawDefault) ?? fallback)
          : type === "select"
            ? (options.some((o) => o.value === String(rawDefault)) ? String(rawDefault) : fallback)
            : str(rawDefault, type === "textarea" ? MAX_FIELD_TEXTAREA : MAX_FIELD_TEXT);
    seen.add(key);
    fields.push({
      key,
      label: str(f.label, 80) || key,
      type,
      hint: str(f.hint, 300),
      placeholder: str(f.placeholder, 200),
      required: bool(f.required, false),
      default: value,
      options,
      min,
      max,
    });
  }

  const endpoints: PluginCatalogEndpoint[] = Array.isArray(c.endpoints)
    ? c.endpoints
        .filter((e): e is Record<string, unknown> => !!e && typeof e === "object")
        .map((e) => ({
          method: str(e.method, 8).toUpperCase() || "GET",
          path: str(e.path, 120),
          what: str(e.what, 200),
        }))
        .filter((e) => e.path !== "")
        .slice(0, 12)
    : [];

  const how = Array.isArray(c.how)
    ? c.how.map((line) => str(line, 400)).filter(Boolean).slice(0, 12)
    : [];

  const hooks = Array.isArray(c.hooks)
    ? c.hooks.map((h) => str(h, 24)).filter(Boolean).slice(0, 8)
    : [];

  // `declared` is true once anything real was said — a catalog.json that is an
  // empty object is still "not declared", because there is nothing to show.
  const declared =
    !!str(c.tagline, 140) ||
    !!str(c.what, 4000) ||
    fields.length > 0 ||
    how.length > 0 ||
    hooks.length > 0 ||
    endpoints.length > 0;

  return {
    tagline: str(c.tagline, 140),
    category,
    icon: str(c.icon, 8) || "🧩",
    audience: str(c.audience, 80),
    what: str(c.what, 4000),
    how,
    hooks,
    endpoints,
    perStation: bool(c.perStation, false),
    fields,
    declared,
  };
}

/** One field by key, or undefined. */
export function fieldFor(catalog: PluginCatalog, key: string): PluginField | undefined {
  return catalog.fields.find((f) => f.key === key);
}

/**
 * The settings a plugin starts life with — the declared defaults, and every
 * declared field present so `panel.config.get` never has to distinguish
 * "unset" from "the empty string" for a field the author declared.
 */
export function defaultConfig(catalog: PluginCatalog): PluginConfig {
  const config: PluginConfig = {};
  for (const field of catalog.fields) config[field.key] = field.default ?? (field.type === "boolean" ? false : "");
  return config;
}

/** The station ids a settings document scopes to; empty means every station. */
export function scopeStations(config: PluginConfig): string[] {
  const raw = config[CONFIG_SCOPE_KEY];
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const value of raw) {
    const id = typeof value === "string" ? value.trim() : "";
    if (id && !out.includes(id) && out.length < MAX_SCOPE_STATIONS) out.push(id);
  }
  return out;
}

/**
 * Does this plugin's scope cover a station? An unscoped plugin covers
 * everything, and an event that names no station (`tick`) is never filtered —
 * a scoped watchdog still has to wake up, or scoping it would silently disable
 * the half of it that has nothing to do with a station.
 */
export function scopeAllows(config: PluginConfig, stationId: string | null | undefined): boolean {
  const list = scopeStations(config);
  if (list.length === 0) return true;
  if (!stationId) return true;
  return list.includes(stationId);
}

/** What a required field is still missing — the "Needs setup" badge's input. */
export function missingRequired(catalog: PluginCatalog, config: PluginConfig): string[] {
  return catalog.fields
    .filter((f) => f.required && !isFilled(f, config[f.key]))
    .map((f) => f.label);
}

/** True when a value counts as "set" for a required field. */
export function isFilled(field: PluginField, value: unknown): boolean {
  if (field.type === "boolean") return true; // a switch is always answered
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value === "boolean") return true;
  return String(value ?? "").trim() !== "";
}

/**
 * Coerce one submitted value the way the field type promises, or say why not.
 *
 * A value that is **absent** (not sent at all) falls back to the field's
 * declared default, so a caller may post the settings it means to change; an
 * explicitly empty value is still a value, which is what lets a host clear a
 * webhook URL again.
 */
function coerce(field: PluginField, submitted: unknown): { ok: true; value: PluginConfigValue } | { ok: false; error: string } {
  const value = submitted === undefined ? field.default : submitted;
  const bad = (why: string) => ({ ok: false as const, error: `${field.label}: ${why}` });
  if (field.type === "boolean") return { ok: true, value: bool(value, false) };
  if (field.type === "number") {
    const n = finite(value);
    if (n === null) return bad("enter a number");
    if (field.min !== null && n < field.min) return bad(`it cannot be less than ${field.min}`);
    if (field.max !== null && n > field.max) return bad(`it cannot be more than ${field.max}`);
    return { ok: true, value: n };
  }
  const text = String(value ?? "");
  const trimmed = text.trim();
  if (field.type === "select") {
    if (!field.options.some((o) => o.value === trimmed)) {
      return bad(`choose one of ${field.options.map((o) => o.label).join(", ")}`);
    }
    return { ok: true, value: trimmed };
  }
  const max = field.type === "textarea" ? MAX_FIELD_TEXTAREA : MAX_FIELD_TEXT;
  if (text.length > max) return bad(`keep it under ${max} characters`);
  if (trimmed === "") return { ok: true, value: "" };
  if (field.type === "url" && !looksLikeUrl(trimmed)) return bad("that is not an http(s) URL");
  if (field.type === "email" && !looksLikeEmail(trimmed)) return bad("that is not an email address");
  return { ok: true, value: trimmed };
}

/**
 * Validate and normalise a settings document submitted by the console.
 *
 * Unknown keys are dropped rather than stored: a settings row that grows keys no
 * plugin reads is how a store ends up lying about what is configured. The scope
 * list is normalised too, so a station that was deleted simply stops matching.
 */
export function normalizeConfig(
  catalog: PluginCatalog,
  values: unknown
): { ok: true; config: PluginConfig } | { ok: false; error: string } {
  if (!values || typeof values !== "object" || Array.isArray(values)) {
    return { ok: false, error: "Settings must be an object." };
  }
  const raw = values as Record<string, unknown>;
  const config: PluginConfig = {};
  for (const field of catalog.fields) {
    const result = coerce(field, raw[field.key]);
    if (!result.ok) return result;
    if (field.required && !isFilled(field, result.value)) {
      return { ok: false, error: `${field.label} is required.` };
    }
    config[field.key] = result.value;
  }
  if (Array.isArray(raw[CONFIG_SCOPE_KEY])) {
    config[CONFIG_SCOPE_KEY] = scopeStations({ [CONFIG_SCOPE_KEY]: raw[CONFIG_SCOPE_KEY] });
  }
  return { ok: true, config };
}

/**
 * How a stored value is described in a log line, a status response or the
 * "what is configured" summary — with the long, secret-looking ones masked, so
 * a webhook URL in a screenshot is not a way to post as this station.
 */
export function describeConfigValue(field: PluginField, value: unknown): string {
  if (field.type === "boolean") return value ? "on" : "off";
  const text = String(value ?? "").trim();
  if (!text) return "—";
  if (field.type === "url" || field.type === "email" || field.key.toLowerCase().includes("secret")) {
    return maskValue(text);
  }
  return text.length > 60 ? `${text.slice(0, 57)}…` : text;
}

/** `https://hooks.slack.com/services/T000/B000/XXXX` → `https://hooks.sla…XXXX`. */
export function maskValue(value: string): string {
  const text = value.trim();
  if (text === "") return "";
  if (text.length <= 12) return "•".repeat(Math.max(text.length, 3));
  return `${text.slice(0, 10)}…${text.slice(-4)}`;
}

/** The shelf order the store renders: the declared order, then what is left. */
export function sortedCategories(): PluginCategory[] {
  return [...PLUGIN_CATEGORIES];
}
