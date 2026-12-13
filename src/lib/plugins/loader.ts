/**
 * Plugin loader — discovers, validates, imports and manages plugins.
 *
 * Discovery contract (documented in plugins/README.md):
 *
 *   plugins/
 *     my-plugin/
 *       plugin.json     ← manifest (id, name, version, permissions, entry)
 *       index.mjs       ← entry module: DEFAULT-EXPORTS the definition
 *
 * - Scanned at server boot from `process.cwd()` (with the same nearby-root
 *   fallbacks the migration runner uses, so a panel started from elsewhere
 *   still finds its plugins).
 * - A plugin is loaded only when: the manifest parses, the entry module
 *   imports without throwing, and the module actually registers a definition.
 * - Enablement is a DB setting (`plugin_enabled_<id>`, default "1") so admins
 *   can switch a plugin off without deleting files; the loader applies it and
 *   the runtime honours it per event.
 * - Everything is best-effort: one broken plugin logs an error (shown in
 *   Admin → Plugins) and never blocks the panel from starting.
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { settings } from "../schema";
import {
  INSTALL_SETTING_PREFIX,
  apiFor,
  catalogFor,
  forgetPlugin,
  hydratePluginConfig,
  hydratePluginState,
  readPluginRecords,
  refreshPluginSettings,
  registry,
  sanitizeManifest,
  savePluginConfig,
  type LoadedManifest,
  type PluginDefinition,
} from "./registry";
import { defaultConfig, sanitizeCatalog, type PluginConfig } from "./catalog-shared";

/**
 * Import an operator-installed module from disk at runtime.
 *
 * A plain `import(computedPath)` is rewritten by Next's bundler (Turbopack and
 * webpack) into its own resolver, which refuses a path it cannot analyse — the
 * shipped plugins failed to load with "Cannot find module as expression is too
 * dynamic" for exactly that reason. Building the call at runtime keeps it a real
 * ESM dynamic import, which is what a plugin entry has to be: a plain .mjs on
 * disk, outside any bundle graph.
 */
type RuntimeImport = (specifier: string) => Promise<Record<string, unknown>>;
let runtimeImport: RuntimeImport | null = null;

/**
 * Build the dynamic import lazily.
 *
 * `new Function` is rejected by workerd at module evaluation, which made every
 * page that imports this module — notably /plugins — answer 500 on Cloudflare.
 * Keeping it inside this function lets the static catalogue render there, while
 * a host that actually installs a plugin still gets the real Node ESM import.
 * A Workers host that tries to load a plugin reports the usual per-plugin
 * import error instead of failing the whole page.
 */
function importPluginModule(specifier: string): Promise<Record<string, unknown>> {
  runtimeImport ??= new Function("specifier", "return import(specifier)") as RuntimeImport;
  return runtimeImport(specifier);
}

/** Where plugins live. PLUGIN_DIR env override for unusual installs. */
function pluginDirs(): string[] {
  const override = (process.env.PLUGIN_DIR || "").trim();
  if (override) return [path.resolve(override)];
  return ["plugins", path.join("..", "plugins"), path.join("..", "..", "plugins")].map((rel) =>
    path.resolve(/* turbopackIgnore: true */ process.cwd(), rel)
  );
}

function findPluginsDir(): string | null {
  for (const dir of pluginDirs()) {
    try {
      if (statSync(dir).isDirectory()) return dir;
    } catch {
      /* try the next candidate */
    }
  }
  return null;
}

/**
 * Read every `plugin.json` under the plugins dir — and the `catalog.json`
 * beside it, which is how the plugin describes itself to the store (category,
 * tagline, settings form). Invalid manifests are returned as errors so the
 * admin sees exactly what failed and why.
 */
export function scanManifests(): {
  dir: string;
  manifest: LoadedManifest | null;
  catalog: ReturnType<typeof sanitizeCatalog>;
  error?: string;
}[] {
  const root = findPluginsDir();
  if (!root) return [];
  const out: {
    dir: string;
    manifest: LoadedManifest | null;
    catalog: ReturnType<typeof sanitizeCatalog>;
    error?: string;
  }[] = [];
  for (const entry of readdirSync(/* turbopackIgnore: true */ root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(/* turbopackIgnore: true */ root, entry.name);
    const file = path.join(dir, "plugin.json");
    if (!existsSync(file)) continue;
    // Read the catalog first: even a folder whose manifest is broken is worth
    // showing on the shelf, named by its folder, rather than vanishing.
    const catalog = readCatalog(dir);
    try {
      const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
      const manifest = sanitizeManifest(raw);
      if (!manifest) {
        out.push({ dir, manifest: null, catalog, error: "plugin.json is not a valid manifest (bad or missing id?)" });
        continue;
      }
      // The folder name is the source of truth for the id: two folders may not
      // collide, and the URL prefix must match what an operator sees on disk.
      if (manifest.id !== entry.name.toLowerCase()) {
        out.push({
          dir,
          manifest: null,
          catalog,
          error: `manifest id "${manifest.id}" must match the folder name "${entry.name}"`,
        });
        continue;
      }
      out.push({ dir, manifest, catalog });
    } catch (err) {
      out.push({ dir, manifest: null, catalog, error: `plugin.json unreadable: ${(err as Error).message}` });
    }
  }
  return out;
}

/**
 * A folder's optional `catalog.json`. Unreadable or malformed JSON is not an
 * error the operator has to fix: the console shows the plugin under Developer
 * with no settings form, which is exactly what a plugin that declared nothing
 * deserves.
 */
function readCatalog(dir: string): ReturnType<typeof sanitizeCatalog> {
  const file = path.join(dir, "catalog.json");
  if (!existsSync(file)) return sanitizeCatalog(null);
  try {
    return sanitizeCatalog(JSON.parse(readFileSync(file, "utf8")));
  } catch (err) {
    console.error(`[plugins] ${path.basename(dir)} catalog.json unreadable: ${(err as Error).message}`);
    return sanitizeCatalog(null);
  }
}

/** Persist one enable flag (the console's pause/resume switch). */
export async function setPluginEnabled(id: string, enabled: boolean): Promise<void> {
  const key = `plugin_enabled_${id}`;
  const value = enabled ? "1" : "0";
  await db()
    .insert(settings)
    .values({ key, value })
    .onConflictDoUpdate({ target: settings.key, set: { value } });
  const manifest = registry().manifests.get(id);
  if (manifest) manifest.enabled = enabled;
}

/** The settings key holding a plugin's install record (owned by the registry). */
export { INSTALL_SETTING_PREFIX };

/**
 * Install, or pause/resume, a plugin — the store's two bookkeeping actions.
 *
 * Install writes the record, switches the plugin on and seeds its declared
 * settings (so a plugin that ships with sane defaults is usable immediately and
 * one that needs a webhook URL shows as *needs setup* rather than broken). A
 * plugin installed before keeps whatever an admin configured: the seed is only
 * written when there is nothing saved.
 */
export async function installPlugin(id: string): Promise<void> {
  // Answer "has an admin configured this before?" against the database, never
  // against whatever this process happens to have cached — a stale cache entry
  // whose row was deleted would otherwise be seeded straight back in.
  await refreshPluginSettings(true);
  const now = new Date().toISOString();
  await db()
    .insert(settings)
    .values({ key: `${INSTALL_SETTING_PREFIX}${id}`, value: now })
    .onConflictDoUpdate({ target: settings.key, set: { value: now } });
  await setPluginEnabled(id, true);
  const existing = registry().configCache.get(id);
  const config: PluginConfig = existing ?? defaultConfig(catalogFor(id));
  await savePluginConfig(id, config);
  const manifest = registry().manifests.get(id);
  if (manifest) {
    manifest.installed = true;
    manifest.installedAt = now;
  }
}

/**
 * Uninstall a plugin: it stops receiving events, and everything it stored here
 * — settings, state, log — is deleted. The files are left on disk on purpose
 * (the panel ships them, so reinstalling is one press); what uninstalling means
 * is that this install no longer runs it or keeps its data.
 */
export async function uninstallPlugin(id: string): Promise<void> {
  await refreshPluginSettings(true);
  await setPluginEnabled(id, false);
  try {
    await db().delete(settings).where(eq(settings.key, `${INSTALL_SETTING_PREFIX}${id}`));
  } catch (err) {
    console.error(`[plugins] could not remove the install record for ${id}:`, (err as Error).message);
  }
  await forgetPlugin(id);
  const manifest = registry().manifests.get(id);
  if (manifest) {
    manifest.installed = false;
    manifest.installedAt = null;
  }
}

export type LoadReport = {
  discovered: number;
  /** Installed and running. */
  loaded: string[];
  /** Installed but paused by the switch. */
  disabled: string[];
  /** Present in plugins/ but never installed here — the store's shelf. */
  available: string[];
  failed: { id: string; error: string }[];
};

/**
 * Load every plugin from disk. Called once from instrumentation at boot —
 * after migrations, so the settings and plugin tables exist.
 */
export async function loadPlugins(): Promise<LoadReport> {
  const report: LoadReport = { discovered: 0, loaded: [], disabled: [], available: [], failed: [] };
  const r = registry();

  // Fresh process state: the scan is the source of truth for what exists.
  r.defs.clear();
  r.manifests.clear();
  r.errors.clear();
  r.apis.clear();
  r.catalogs.clear();

  const records = await readPluginRecords();

  for (const found of scanManifests()) {
    report.discovered += 1;
    const manifest = found.manifest;
    const shelfId = manifest?.id ?? path.basename(found.dir);
    // The store's view of a plugin comes from its own catalog.json, so it is
    // registered whether or not the module turned out to be loadable: a plugin
    // that fails to import still has to be visible, with its error, on its page.
    r.catalogs.set(shelfId, found.catalog);
    if (!manifest) {
      r.errors.set(shelfId, found.error ?? "invalid manifest");
      report.failed.push({ id: shelfId, error: found.error ?? "invalid manifest" });
      continue;
    }
    const id = manifest.id;
    const installedAt = records.installed.get(id) ?? null;
    manifest.installed = installedAt !== null;
    manifest.installedAt = installedAt;
    // Installed ⇒ on unless the switch says otherwise. Not installed ⇒ off, no
    // matter what a leftover switch says — the store is what decides to run code.
    manifest.enabled = installedAt !== null && (records.enabled.get(id) ?? true);

    if (!manifest.installed) {
      r.manifests.set(id, manifest); // on the shelf: shown in the console, not loaded
      report.available.push(id);
      continue;
    }

    if (!manifest.enabled) {
      // A paused plugin is still imported, so the console can list its hooks and
      // the operator can see what they paused. Its hooks are skipped per event by
      // the dispatcher, and its request endpoints answer 404.
      r.manifests.set(id, manifest);
      report.disabled.push(id);
    }

    const entryPath = path.join(found.dir, manifest.entry);
    if (!existsSync(entryPath)) {
      const error = `entry "${manifest.entry}" not found in ${path.basename(found.dir)}`;
      r.errors.set(id, error);
      report.failed.push({ id, error });
      continue;
    }

    try {
      // Dynamic import of the operator-installed module, with the registering
      // id set so registerPlugin() inside the module lands on this plugin.
      // Imports are sequential on purpose: the registering id is shared state.
      //
      // Entries are self-contained .mjs (or .js) ES modules with a DEFAULT
      // EXPORT of the definition — they must not import panel code, because a
      // computed import is outside Next's bundle graph and plain Node cannot
      // parse TypeScript. The panel api reaches hooks inside the payload, so
      // no import is ever needed.
      setRegisteringId(id);
      let imported: unknown;
      try {
        imported = await importPluginModule(pathToFileURL(entryPath).href);
      } finally {
        setRegisteringId(null);
      }
      const def = r.defs.get(id) ?? extractDefault(imported);
      if (!def) {
        const error = `module loaded but did not register — default-export the definition object or call registerPlugin({ … }) in ${manifest.entry}`;
        r.errors.set(id, error);
        report.failed.push({ id, error });
        continue;
      }
      if (!r.defs.has(id)) r.defs.set(id, def);
      manifest.loaded = true;
      r.manifests.set(id, manifest);
      apiFor(id, manifest.permissions);
      if (manifest.enabled) report.loaded.push(id);
    } catch (err) {
      const error = `import failed: ${(err as Error).message}`;
      r.errors.set(id, error);
      report.failed.push({ id, error });
    }
  }

  // Hydrate persisted state and saved settings so api.state.get and
  // panel.config.get work from the first event.
  await hydratePluginState();
  await hydratePluginConfig();

  const summary = `plugins: ${report.loaded.length} loaded${
    report.disabled.length ? `, ${report.disabled.length} paused` : ""
  }${report.available.length ? `, ${report.available.length} available` : ""}${
    report.failed.length ? `, ${report.failed.length} failed` : ""
  }`;
  console.log(`[letsstreamit] ${summary}${report.loaded.length ? ` (${report.loaded.join(", ")})` : ""}`);
  return report;
}

/**
 * Re-run the scan without a server restart (Admin → Plugins → Rescan). Same
 * guarantees as boot: a plugin that fails ends up in errors, not in the way.
 */
export async function reloadPlugins(): Promise<LoadReport> {
  return loadPlugins();
}

/**
 * Register a plugin definition. Called from the plugin's entry module — either
 * directly, or (the usual form) by the loader reading the module's default
 * export. The definition is stored under the id of the manifest currently
 * being imported, which the loader records in `registeringId`.
 */
export function registerPlugin(def: PluginDefinition): void {
  const r = registry();
  const id = registeringId;
  if (!id) {
    console.error("[plugins] registerPlugin() called outside of a plugin import — ignored");
    return;
  }
  r.defs.set(id, def);
}

/**
 * Accept both registration styles: a module that called registerPlugin()
 * during import, and a module that simply default-exports the definition.
 */
function extractDefault(imported: unknown): PluginDefinition | null {
  const mod = imported as { default?: unknown } | undefined;
  const d = mod?.default;
  if (!d || typeof d !== "object") return null;
  const def = d as PluginDefinition;
  if (!def.events && !def.request) return null;
  return def;
}

/** Module currently being imported (set by the loader, read by registerPlugin). */
let registeringId: string | null = null;

/** @internal — the loader wraps each import so registerPlugin knows its owner. */
export function setRegisteringId(id: string | null): void {
  registeringId = id;
}

/** Convenience for plugin authors: build a definition object. */
export function definePlugin(def: PluginDefinition): PluginDefinition {
  return def;
}
