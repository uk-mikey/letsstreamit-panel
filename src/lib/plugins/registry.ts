/**
 * Plugin runtime — how plugins hook into the panel and what they may call.
 *
 * Split of responsibilities:
 *
 *   - plugins declare their hooks with `registerPlugin()` when the loader
 *     imports their entry file;
 *   - panel code fires the hooks through the `run*` helpers below, which never
 *     throw — a broken plugin must never break broadcasting;
 *   - plugins talk back through the `PluginApi` object they receive: a
 *     permission-gated, namespaced slice of panel functionality. Every call
 *     past the plugin's declared permissions throws.
 *
 * This is not a security boundary: plugins run in-process with the panel and
 * can `import` node modules directly. It is an *isolation* boundary — the
 * documented surface a plugin is supposed to use — so panel upgrades stay
 * compatible with plugins and a buggy plugin stays debuggable. Installing a
 * plugin is a deliberate operator act (drop the folder, restart); the loader
 * only activates plugins whose manifest honestly describes them, and the
 * admin UI (Admin → Plugins) surfaces everything that loaded, with errors.
 *
 * Global storage: under Next.js the instrumentation module and API route
 * modules can land in different module instances, so the registry and its
 * caches hang off globalThis — one process, one registry.
 */

import { and, desc, eq } from "drizzle-orm";
import { db } from "../db";
import { pluginLog, pluginStates, settings } from "../schema";
import {
  defaultConfig,
  missingRequired,
  sanitizeCatalog,
  scopeAllows,
  scopeStations,
  type PluginCatalog,
  type PluginConfig,
} from "./catalog-shared";

/* ---------------------------------------------------------------------------
 * Types a plugin author sees (also re-exported from src/lib/plugins.ts)
 * ------------------------------------------------------------------------ */

export type PluginEventMap = {
  /** Fired every 60s by the scheduler tick (after its own work succeeds). */
  tick: { at: string };
  /**
   * A station's stream engine started or stopped. `onAir` is what tells the two
   * apart — the same hook fires for both, so a plugin that announces "went live"
   * has to be able to see which direction it is.
   */
  stream: { stationId: string; stationName: string; onAir: boolean; at: string };
  /** A track was broadcast on a station (recordTrack recorded it). */
  track: { stationId: string; stationName: string; raw: string; artist: string | null; title: string };
  /** A listener-side contact arrived (post-persistence). */
  contact: { kind: "request" | "tip" | "signup" | "chat"; stationId: string | null; summary: string };
};

export type PluginEventName = keyof PluginEventMap;

/** Payload handed to an event hook = the event plus the plugin's api. */
export type PluginEventPayload<K extends PluginEventName> = PluginEventMap[K] & {
  panel: PluginApi;
};

/** A request routed to a plugin through the proxy endpoint. */
export type PluginHttpRequest = {
  method: string;
  /** Path under /api/plugins/<id>/ — e.g. "status" for .../<id>/status. */
  path: string;
  query: URLSearchParams;
  /** Parsed JSON body when content-type is application/json, else undefined. */
  json: unknown | undefined;
  /** Raw body text (≤ 200 KB). Null when there was none. */
  rawBody: string | null;
  /** Email of the authenticated caller, when one exists. */
  userEmail: string | null;
  /** Role of the authenticated caller, when one exists. */
  userRole: string | null;
  panel: PluginApi;
};

export type PluginHttpResponse = {
  status: number;
  contentType?: string;
  headers?: Record<string, string>;
  /** Response body — string (utf-8) or object (auto-JSON). */
  body?: string | object;
};

export type PluginRequestHandler = (
  req: PluginHttpRequest
) => Promise<PluginHttpResponse> | PluginHttpResponse;

/** What a plugin may call on the api object it receives. */
export type PluginPermission = "log" | "state" | "fetch" | "templates" | "events" | "config";

export type PluginApi = {
  id: string;
  has: (perm: PluginPermission) => boolean;
  /** Append a line to the plugin's log (Admin → Plugins shows the latest). */
  log: (message: string, data?: unknown) => Promise<void>;
  /**
   * The settings an admin saved for this plugin in Admin → Plugins → the
   * plugin's own page. Read-only by design: the console owns the form, the
   * plugin owns the behaviour those values drive.
   */
  config: {
    /** One saved value, or `fallback` when it was never set. */
    get: <T extends string | number | boolean = string>(key: string, fallback?: T) => T;
    /** Every declared value, as stored (the scope list included). */
    all: () => PluginConfig;
    /** The stations this install is scoped to; empty means every station. */
    stations: () => string[];
  };
  state: {
    get: <T = unknown>(key: string) => Promise<T | null>;
    set: (key: string, value: unknown) => Promise<void>;
    delete: () => Promise<void>;
  };
  /** Bounded outbound HTTP (10s timeout) — for webhooks and third-party APIs. */
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  templates: {
    /** {{name}} substitution; unknown variables become empty strings. */
    render: (template: string, vars: Record<string, string>) => string;
    /** Send mail through the panel's configured SMTP (logged to pluginLog). */
    send: (opts: { to: string; subject: string; text: string }) => Promise<boolean>;
  };
  events: {
    /** Subscribe to a custom topic published by other plugins or the panel. */
    on: (topic: string, fn: (payload: unknown) => void) => void;
  };
};

/** The hook object a plugin module passes to `registerPlugin()`. */
export type PluginDefinition = {
  events?: {
    [K in PluginEventName]?: (payload: PluginEventPayload<K>) => void | Promise<void>;
  };
  request?: PluginRequestHandler;
};

/* ---------------------------------------------------------------------------
 * Global registry
 * ------------------------------------------------------------------------ */

type Registry = {
  /** plugin id → definition (the hooks). */
  defs: Map<string, PluginDefinition>;
  /** plugin id → manifest as loaded (enabled/loaded flags included). */
  manifests: Map<string, LoadedManifest>;
  /** plugin id → load error (plugins whose module failed to import). */
  errors: Map<string, string>;
  /** plugin id → api object handed to that plugin. */
  apis: Map<string, PluginApi>;
  /** plugin id → its catalog.json (store presentation + settings schema). */
  catalogs: Map<string, PluginCatalog>;
  /** plugin id → the settings document an admin saved (defaults until then). */
  configCache: Map<string, PluginConfig>;
  /** topic → subscribers (plugins + panel code). */
  listeners: Map<string, Set<(payload: unknown) => void>>;
  /** in-memory state cache (plugin id → key → value). */
  stateCache: Map<string, Map<string, unknown>>;
};

const g = globalThis as unknown as { __lsiPlugins?: Registry };

/** Internal store accessor — exported for the verify script and admin tools. */
export function registry(): Registry {
  if (!g.__lsiPlugins) {
    g.__lsiPlugins = {
      defs: new Map(),
      manifests: new Map(),
      errors: new Map(),
      apis: new Map(),
      catalogs: new Map(),
      configCache: new Map(),
      listeners: new Map(),
      stateCache: new Map(),
    };
  }
  return g.__lsiPlugins;
}

/**
 * Test-only: clear everything, and mark the settings as just read.
 *
 * The second half matters: a fixture registered here has no install record in
 * the database, and the periodic refresh would (correctly) switch it off before
 * the first event reached it. Marking the read as fresh keeps the next few
 * seconds of fixtures answering, which is what a test needs.
 */
export function resetPluginsForTests(): void {
  const r = registry();
  for (const m of [r.defs, r.manifests, r.errors, r.apis, r.catalogs, r.configCache, r.listeners, r.stateCache]) {
    m.clear();
  }
  settingsReadAt = Date.now();
}

/* ---------------------------------------------------------------------------
 * Manifests
 * ------------------------------------------------------------------------ */

/** Raw manifest shape (plugins/<dir>/plugin.json). */
export type PluginManifest = {
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  panelApi: string;
  permissions: PluginPermission[];
  entry: string;
};

export type LoadedManifest = PluginManifest & {
  /**
   * Runtime-only: whether the plugin receives events. An installed plugin is on
   * unless its switch says otherwise; a plugin that was never installed here is
   * off, however present its folder is.
   */
  enabled: boolean;
  /** True when this install has an install record for the plugin. */
  installed: boolean;
  /** When it was installed (ISO), for the console's "installed …" line. */
  installedAt: string | null;
  /** Set when the module imported and registered successfully. */
  loaded: boolean;
};

const ALL_PERMISSIONS: PluginPermission[] = ["log", "state", "fetch", "templates", "events", "config"];

/**
 * Validate a raw manifest object. Lenient on optional strings, strict on the
 * identity: id must match /^[a-z0-9][a-z0-9-]{0,47}$/ — it becomes a URL
 * segment and a database namespace — and permissions must be from the list.
 */
export function sanitizeManifest(raw: unknown): LoadedManifest | null {
  if (!raw || typeof raw !== "object") return null;
  const m = raw as Record<string, unknown>;
  // No silent case-folding: the id must already be lowercase, or the folder
  // name and URL prefix would disagree with what the author wrote.
  const id = typeof m.id === "string" ? m.id.trim() : "";
  if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(id)) return null;
  const str = (v: unknown, max: number, fallback: string): string => {
    const s = typeof v === "string" ? v.trim() : "";
    return s ? s.slice(0, max) : fallback;
  };
  const perms = Array.isArray(m.permissions)
    ? (m.permissions as unknown[]).filter(
        (p): p is PluginPermission =>
          typeof p === "string" && (ALL_PERMISSIONS as string[]).includes(p)
      )
    : [];
  return {
    id,
    name: str(m.name, 80, id),
    version: str(m.version, 32, "0.0.0"),
    description: str(m.description, 500, ""),
    author: str(m.author, 120, ""),
    panelApi: str(m.panelApi, 16, "1"),
    permissions: perms,
    entry: str(m.entry, 200, "index.ts"),
    // Installation and enablement both come from the DB at load time. The
    // defaults here describe a plugin nobody has installed yet: discoverable in
    // the store, running nothing.
    enabled: false,
    installed: false,
    installedAt: null,
    loaded: false,
  };
}

/* ---------------------------------------------------------------------------
 * The api object handed to plugins
 * ------------------------------------------------------------------------ */

/** Build (or fetch) the api object for a plugin id — the same object every time. */
export function apiFor(pluginId: string, permissions: PluginPermission[]): PluginApi {
  const r = registry();
  const existing = r.apis.get(pluginId);
  if (existing) return existing;
  const has = (perm: PluginPermission): boolean => permissions.includes(perm);
  const assertPerm = (perm: PluginPermission): void => {
    if (!has(perm)) throw new Error(`Plugin '${pluginId}' lacks the '${perm}' permission`);
  };
  const api: PluginApi = {
    id: pluginId,
    has,
    config: {
      // Read live from the cache, never captured: an admin saving a settings
      // form has to change what the very next hook sees, without a reload.
      get: <T extends string | number | boolean = string>(key: string, fallback?: T): T => {
        assertPerm("config");
        const value = configFor(pluginId)[key];
        if (value === undefined || Array.isArray(value)) {
          if (fallback !== undefined) return fallback;
          return ("" as unknown) as T;
        }
        return value as unknown as T;
      },
      all: () => {
        assertPerm("config");
        return { ...configFor(pluginId) };
      },
      stations: () => {
        assertPerm("config");
        return scopeStations(configFor(pluginId));
      },
    },
    log: async (message, data) => {
      if (!has("log")) throw new Error(`Plugin '${pluginId}' lacks the 'log' permission`);
      const line = String(message ?? "").slice(0, 2000);
      const blob = data === undefined ? "" : JSON.stringify(data).slice(0, 4000);
      try {
        await db().insert(pluginLog).values({ plugin: pluginId, message: line, data: blob });
      } catch (err) {
        console.error(`[plugins] ${pluginId} log write failed:`, (err as Error).message);
      }
    },
    state: {
      get: async <T>(key: string): Promise<T | null> => {
        if (!has("state")) throw new Error(`Plugin '${pluginId}' lacks the 'state' permission`);
        const cached = r.stateCache.get(pluginId);
        if (cached?.has(key)) return cached.get(key) as T;
        return null; // loader hydrates from the DB at boot; cache misses are null
      },
      set: async (key: string, value: unknown) => {
        if (!has("state")) throw new Error(`Plugin '${pluginId}' lacks the 'state' permission`);
        const m = r.stateCache.get(pluginId) ?? new Map<string, unknown>();
        m.set(key, value);
        r.stateCache.set(pluginId, m);
        await savePluginState(pluginId);
      },
      delete: async () => {
        if (!has("state")) throw new Error(`Plugin '${pluginId}' lacks the 'state' permission`);
        r.stateCache.delete(pluginId);
        await savePluginState(pluginId);
      },
    },
    fetch: async (url: string, init?: RequestInit) => {
      if (!has("fetch")) throw new Error(`Plugin '${pluginId}' lacks the 'fetch' permission`);
      return fetch(url, { ...init, signal: AbortSignal.timeout(10_000) });
    },
    templates: {
      render: (template, vars) => {
        if (!has("templates")) throw new Error(`Plugin '${pluginId}' lacks the 'templates' permission`);
        return renderTemplate(template, vars);
      },
      send: async (opts) => {
        if (!has("templates")) throw new Error(`Plugin '${pluginId}' lacks the 'templates' permission`);
        return sendPluginTemplate(pluginId, opts);
      },
    },
    events: {
      on: (topic, fn) => {
        if (!has("events")) throw new Error(`Plugin '${pluginId}' lacks the 'events' permission`);
        if (typeof fn !== "function") return;
        const set = r.listeners.get(topic) ?? new Set<(p: unknown) => void>();
        set.add(fn);
        r.listeners.set(topic, set);
      },
    },
  };
  r.apis.set(pluginId, api);
  return api;
}

/* ---------------------------------------------------------------------------
 * Event dispatch — never throws
 * ------------------------------------------------------------------------ */

/** Fire one event at every plugin that subscribed to it. Never throws. */
export async function runEvent<K extends PluginEventName>(
  name: K,
  payload: PluginEventMap[K]
): Promise<void> {
  // A pause, an install or a settings save made in another process has to reach
  // this one before it decides what runs (see refreshPluginSettings).
  await refreshPluginSettings();
  for (const [id, def] of registry().defs) {
    const fn = def.events?.[name];
    if (!fn) continue;
    const manifest = registry().manifests.get(id);
    if (manifest && !manifest.enabled) continue;
    // The admin's scope: a plugin installed for some of the accounts only hears
    // about the stations those accounts own. Events that name no station (the
    // tick) are never filtered — see `scopeAllows`.
    const stationId = (payload as { stationId?: string | null }).stationId ?? null;
    if (!scopeAllows(configFor(id), stationId)) continue;
    try {
      const api = registry().apis.get(id) ?? apiFor(id, ALL_PERMISSIONS);
      await (fn as (p: PluginEventPayload<K>) => unknown)({ ...payload, panel: api });
    } catch (err) {
      console.error(`[plugins] '${id}' ${name} hook failed:`, (err as Error).message);
    }
  }
}

/** Fire the scheduler tick event for plugins. Never throws. */
export function runTick(): Promise<void> {
  return runEvent("tick", { at: new Date().toISOString() });
}

/**
 * A track was broadcast — fired from recordTrack (src/lib/history.ts) after
 * the history row is inserted. `raw` is the pre-split engine title.
 * Never throws.
 */
export function runTrackEvent(
  stationId: string,
  stationName: string,
  raw: string,
  artist: string | null,
  title: string
): Promise<void> {
  return runEvent("track", { stationId, stationName, raw, artist, title });
}

/** A station's engine started (fired from the start route after success). */
export function streamStarted(stationId: string, stationName: string): Promise<void> {
  return runEvent("stream", { stationId, stationName, onAir: true, at: new Date().toISOString() });
}

/** A station's engine stopped (fired from the stop route after success). */
export function streamStopped(stationId: string, stationName: string): Promise<void> {
  return runEvent("stream", { stationId, stationName, onAir: false, at: new Date().toISOString() });
}

/** Contact events (requests/tips/signups/chat) — fire after the row is saved. */
export function contactEvent(
  kind: PluginEventMap["contact"]["kind"],
  stationId: string | null,
  summary: string
): Promise<void> {
  return runEvent("contact", { kind, stationId, summary });
}

/** Topics a plugin (or the panel) may publish for other plugins. */
export async function publishEvent(topic: string, payload?: unknown): Promise<void> {
  for (const fn of registry().listeners.get(topic) ?? []) {
    try {
      await fn(payload);
    } catch (err) {
      console.error(`[plugins] topic '${topic}' handler failed:`, (err as Error).message);
    }
  }
}

/* ---------------------------------------------------------------------------
 * Request proxy — route /api/plugins/<id>/… into a plugin handler
 * ------------------------------------------------------------------------ */

/**
 * Hand a proxied request to its plugin. Returns null when the plugin does not
 * exist, is disabled, or has no request handler — the route then 404s.
 * Handler failures become a 500 JSON body; the panel route never throws.
 */
export async function dispatchPluginRequest(
  id: string,
  req: Omit<PluginHttpRequest, "panel">
): Promise<PluginHttpResponse | null> {
  // Same reason as runEvent: the console may have paused or uninstalled this
  // plugin in another worker a moment ago, and an endpoint that keeps answering
  // after "Uninstall" is a bug the operator can see.
  await refreshPluginSettings();
  const r = registry();
  const manifest = r.manifests.get(id);
  if (!manifest || !manifest.enabled) return null;
  const def = r.defs.get(id);
  if (!def?.request) return null;
  const api = r.apis.get(id) ?? apiFor(id, manifest.permissions);
  try {
    return await def.request({ ...req, panel: api });
  } catch (err) {
    console.error(`[plugins] '${id}' request handler failed:`, (err as Error).message);
    return { status: 500, contentType: "application/json", body: { error: "Plugin handler failed." } };
  }
}

/* ---------------------------------------------------------------------------
 * Template mail — DB templates the admin edits; plugins send through it
 * ------------------------------------------------------------------------ */

const TEMPLATE_VARS = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g;

/** {{name}} substitution, unknown vars become "". Pure and exported for tests. */
export function renderTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(TEMPLATE_VARS, (_m, key: string) =>
    Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key]) : ""
  );
}

async function sendPluginTemplate(
  pluginId: string,
  opts: { to: string; subject: string; text: string }
): Promise<boolean> {
  try {
    const { sendMail } = await import("../mailer");
    await sendMail(
      String(opts.to ?? "").slice(0, 320),
      String(opts.subject ?? "").slice(0, 200),
      String(opts.text ?? "").slice(0, 8000)
    );
    await db().insert(pluginLog).values({
      plugin: pluginId,
      message: `mail sent to ${opts.to}`,
      data: JSON.stringify({ subject: opts.subject }).slice(0, 4000),
    });
    return true;
  } catch (err) {
    console.error(`[plugins] ${pluginId} template send failed:`, (err as Error).message);
    return false;
  }
}

/* ---------------------------------------------------------------------------
 * State persistence — one JSONB row per plugin, cached in memory
 * ------------------------------------------------------------------------ */

/**
 * Flush a plugin's state cache to the database (one row per plugin). Called
 * after every state write; a failed write is logged and retried on the next
 * write, never thrown at the plugin.
 */
async function savePluginState(pluginId: string): Promise<void> {
  try {
    const cached = registry().stateCache.get(pluginId);
    const blob = cached ? Object.fromEntries(cached) : {};
    await db()
      .insert(pluginStates)
      .values({ plugin: pluginId, state: blob })
      .onConflictDoUpdate({
        target: pluginStates.plugin,
        set: { state: blob, updatedAt: new Date() },
      });
  } catch (err) {
    console.error(`[plugins] ${pluginId} state save failed:`, (err as Error).message);
  }
}

/**
 * Hydrate the in-memory state cache from the database. Called by the loader at
 * boot; a re-hydrate replaces the cache wholesale.
 */
export async function hydratePluginState(): Promise<void> {
  try {
    const rows = await db().select().from(pluginStates);
    const cache = registry().stateCache;
    cache.clear();
    for (const row of rows) {
      cache.set(
        row.plugin,
        new Map(Object.entries((row.state ?? {}) as Record<string, unknown>))
      );
    }
  } catch (err) {
    console.error("[plugins] state hydration failed:", (err as Error).message);
  }
}

/* ---------------------------------------------------------------------------
 * The catalog and the settings an admin saved (Admin → Plugins)
 * ------------------------------------------------------------------------ */

/** The settings row prefix for one plugin's saved settings document. */
export const CONFIG_SETTING_PREFIX = "plugin_config_";

/** The settings row prefix holding a plugin's install record (an ISO moment). */
export const INSTALL_SETTING_PREFIX = "plugin_installed_";

/** The settings row prefix holding a plugin's on/off switch ("1" / "0"). */
export const ENABLED_SETTING_PREFIX = "plugin_enabled_";

/** Every row of the settings table, which is where all three live. */
async function readSettingsRows(): Promise<{ key: string; value: string }[]> {
  const rows = await db().select().from(settings);
  return rows.map((row) => ({ key: row.key, value: row.value }));
}

/**
 * What this install has done with each plugin: the moment it was installed and
 * whether it is switched on. One query; nothing here is cached.
 *
 * A plugin with no install record is **not running**, however present its folder
 * is — the store is what decides to run code.
 */
export async function readPluginRecords(): Promise<{
  installed: Map<string, string>;
  enabled: Map<string, boolean>;
}> {
  const installed = new Map<string, string>();
  const enabled = new Map<string, boolean>();
  for (const row of await readSettingsRows()) {
    const on = /^plugin_enabled_(.+)$/.exec(row.key);
    if (on) enabled.set(on[1], row.value !== "0");
    const at = /^plugin_installed_(.+)$/.exec(row.key);
    if (at) installed.set(at[1], row.value || new Date(0).toISOString());
  }
  return { installed, enabled };
}

/**
 * How long a re-read of the settings table is trusted for.
 *
 * The loader reads everything at boot and the console's own actions update the
 * process that handled them — which would be enough if a panel were always one
 * process. It is not: Next's dev server serves routes from more than one worker,
 * and a deployment can be fronted by several instances. Without this, pressing
 * Pause in one worker leaves the plugin answering in another, and a saved webhook
 * URL reaches only half the panel.
 *
 * One second is the compromise: a burst of events in the same second costs one
 * query between them, and a change made anywhere is visible everywhere within a
 * second — which for a person pressing a button in a console is immediate, and
 * for a plugin is one event at most.
 */
const SETTINGS_TTL_MS = 1_000;
let settingsReadAt = 0;

/**
 * Re-read install records, switches and saved settings, at most every
 * SETTINGS_TTL_MS (and immediately when forced, which is what a rescan and an
 * install do).
 */
export async function refreshPluginSettings(force = false): Promise<void> {
  const now = Date.now();
  if (!force && now - settingsReadAt < SETTINGS_TTL_MS) return;
  // Set before the read, not after: a read that fails must not be retried in a
  // loop by every event that follows it.
  settingsReadAt = now;
  try {
    const rows = await readSettingsRows();
    const r = registry();

    // 1. Install records and switches, on every plugin this process knows about.
    const installed = new Map<string, string>();
    const enabled = new Map<string, boolean>();
    for (const row of rows) {
      const on = /^plugin_enabled_(.+)$/.exec(row.key);
      if (on) enabled.set(on[1], row.value !== "0");
      const at = /^plugin_installed_(.+)$/.exec(row.key);
      if (at) installed.set(at[1], row.value || new Date(0).toISOString());
    }
    for (const [id, manifest] of r.manifests) {
      const at = installed.get(id) ?? null;
      manifest.installed = at !== null;
      manifest.installedAt = at;
      manifest.enabled = at !== null && (enabled.get(id) ?? true);
    }

    // 2. The settings documents. The whole table was just read, so the cache is
    // replaced rather than merged: a plugin whose row was deleted goes back to
    // its declared defaults, which is what an uninstall means.
    r.configCache.clear();
    for (const row of rows) {
      if (!row.key.startsWith(CONFIG_SETTING_PREFIX)) continue;
      const id = row.key.slice(CONFIG_SETTING_PREFIX.length);
      try {
        const parsed: unknown = JSON.parse(row.value || "{}");
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          r.configCache.set(id, parsed as PluginConfig);
        }
      } catch {
        console.error(`[plugins] ${id} settings are not JSON — using the declared defaults`);
      }
    }
  } catch (err) {
    console.error("[plugins] settings refresh failed:", (err as Error).message);
  }
}

/** Store a plugin's catalog.json (the loader reads it from disk). */
export function setPluginCatalog(pluginId: string, catalog: PluginCatalog): void {
  registry().catalogs.set(pluginId, catalog);
}

/** A plugin's catalog entry; one that never declared anything gets the empty one. */
export function catalogFor(pluginId: string): PluginCatalog {
  return registry().catalogs.get(pluginId) ?? sanitizeCatalog(null);
}

/**
 * The settings document in force for a plugin: what an admin saved, or the
 * defaults its catalog declares when they never saved anything. Read live from
 * the cache — never captured — so a save changes the next hook's behaviour.
 */
export function configFor(pluginId: string): PluginConfig {
  return registry().configCache.get(pluginId) ?? defaultConfig(catalogFor(pluginId));
}

/**
 * Persist a plugin's settings and put them in front of the next event.
 *
 * The database is written first: a save that fails must not leave the running
 * panel believing a webhook URL is configured when the row never landed.
 */
export async function savePluginConfig(pluginId: string, config: PluginConfig): Promise<void> {
  const value = JSON.stringify(config);
  await db()
    .insert(settings)
    .values({ key: `${CONFIG_SETTING_PREFIX}${pluginId}`, value })
    .onConflictDoUpdate({ target: settings.key, set: { value } });
  registry().configCache.set(pluginId, config);
}

/**
 * Read every saved settings document into memory — called by the loader at boot
 * and after a rescan. A row that is not JSON is skipped with a log line: the
 * plugin then runs on its declared defaults rather than receiving nothing.
 */
export async function hydratePluginConfig(): Promise<void> {
  await refreshPluginSettings(true);
}

/**
 * Forget everything a plugin stored here: its settings, its state and its log.
 *
 * This is what **Uninstall** does. The code stays on disk — it shipped with the
 * panel, so reinstalling is one press — and what is deleted is exactly the data
 * the plugin accumulated on this install, which is the part uninstalling is
 * supposed to mean. Log and state deletions are best-effort: a plugin whose
 * data cannot be cleared is still uninstalled, because the alternative is a
 * console that refuses to let go of a plugin it cannot clean up.
 */
export async function forgetPlugin(pluginId: string): Promise<void> {
  registry().configCache.delete(pluginId);
  registry().stateCache.delete(pluginId);
  for (const wipe of [
    () => db().delete(settings).where(eq(settings.key, `${CONFIG_SETTING_PREFIX}${pluginId}`)),
    () => db().delete(pluginStates).where(eq(pluginStates.plugin, pluginId)),
    () => db().delete(pluginLog).where(eq(pluginLog.plugin, pluginId)),
  ]) {
    try {
      await wipe();
    } catch (err) {
      console.error(`[plugins] could not clear ${pluginId} data:`, (err as Error).message);
    }
  }
}

/* ---------------------------------------------------------------------------
 * Snapshots for the admin UI
 * ------------------------------------------------------------------------ */

/**
 * One plugin, as the console draws it: what it is, whether this install has it,
 * what an admin has configured, and what the loader made of its module.
 */
export type PluginSnapshot = {
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  permissions: PluginPermission[];
  /** Installed here, and switched on. */
  enabled: boolean;
  /** Has an install record on this install (uninstalled plugins are shippable only). */
  installed: boolean;
  installedAt: string | null;
  status: "loaded" | "error";
  error?: string;
  hooks: string[];
  stateBytes: number;
  lastLogAt: string | null;
  /** What the store shows: category, tagline, settings schema. */
  catalog: PluginCatalog;
  /** The saved settings document (defaults when nothing was saved). */
  config: PluginConfig;
  /** Required fields still empty — the "Needs setup" badge. */
  missing: string[];
  /** The stations this plugin is scoped to; empty means every station. */
  stations: string[];
  /** The newest log lines this plugin wrote, for its page in the console. */
  recentLogs: { ts: string; message: string }[];
};

/** Everything the admin plugins page shows, in one call. */
export async function pluginSnapshots(): Promise<PluginSnapshot[]> {
  const r = registry();
  const names = new Set<string>([...r.manifests.keys(), ...r.errors.keys()]);
  const lastLogs = new Map<string, Date>();
  const stateSizes = new Map<string, number>();
  const recent = new Map<string, { ts: string; message: string }[]>();
  try {
    const logs = await db()
      .select({ plugin: pluginLog.plugin, ts: pluginLog.ts, message: pluginLog.message })
      .from(pluginLog)
      .orderBy(desc(pluginLog.ts))
      .limit(500);
    for (const row of logs) {
      if (!lastLogs.has(row.plugin)) lastLogs.set(row.plugin, row.ts);
      // Newest first, ten per plugin: enough to answer "what has it been doing?"
      // on its own page without a second query per plugin.
      const lines = recent.get(row.plugin) ?? [];
      if (lines.length < 10) {
        lines.push({ ts: row.ts.toISOString(), message: row.message });
        recent.set(row.plugin, lines);
      }
    }
    const states = await db()
      .select({ plugin: pluginStates.plugin, state: pluginStates.state })
      .from(pluginStates);
    for (const s of states) stateSizes.set(s.plugin, JSON.stringify(s.state ?? {}).length);
  } catch {
    /* database not reachable — show what we know from memory */
  }
  const out: PluginSnapshot[] = [];
  for (const id of names) {
    const manifest = r.manifests.get(id);
    const def = r.defs.get(id);
    const hooks: string[] = [];
    if (def?.events) hooks.push(...Object.keys(def.events));
    if (def?.request) hooks.push("request");
    const catalog = catalogFor(id);
    const config = configFor(id);
    out.push({
      id,
      name: manifest?.name ?? id,
      version: manifest?.version ?? "—",
      description: manifest?.description ?? "",
      author: manifest?.author ?? "",
      permissions: manifest?.permissions ?? [],
      enabled: manifest?.enabled ?? false,
      installed: manifest?.installed ?? false,
      installedAt: manifest?.installedAt ?? null,
      status: manifest ? "loaded" : "error",
      error: r.errors.get(id),
      hooks,
      stateBytes: stateSizes.get(id) ?? 0,
      lastLogAt: lastLogs.get(id)?.toISOString() ?? null,
      catalog,
      config,
      missing: missingRequired(catalog, config),
      stations: scopeStations(config),
      recentLogs: recent.get(id) ?? [],
    });
  }
  // Shelf order first (the store's own categories), then name — the console just
  // renders what it is given, so the order is decided once, here.
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export { and, eq };
