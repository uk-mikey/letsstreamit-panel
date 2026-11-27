/**
 * Panel-facing plugin types — re-exported from the runtime so the panel code
 * and the verify tooling have one import path (`src/lib/plugins.ts`).
 *
 * Plugin *entries* under plugins/ must not import this (or anything else):
 * they are self-contained .mjs modules that default-export their definition.
 * This module exists for TypeScript call sites inside the panel and scripts.
 */
import type {
  PluginDefinition,
  PluginEventMap,
  PluginEventName,
  PluginEventPayload,
  PluginHttpRequest,
  PluginHttpResponse,
  PluginPermission,
  PluginApi,
  PluginManifest,
  LoadedManifest,
  PluginSnapshot,
} from "./plugins/registry";
import type {
  PluginCatalog,
  PluginCatalogEndpoint,
  PluginCategory,
  PluginConfig,
  PluginConfigValue,
  PluginField,
  PluginFieldOption,
  PluginFieldType,
} from "./plugins/catalog-shared";

export type {
  PluginDefinition,
  PluginEventMap,
  PluginEventName,
  PluginEventPayload,
  PluginHttpRequest,
  PluginHttpResponse,
  PluginPermission,
  PluginApi,
  PluginManifest,
  LoadedManifest,
  PluginSnapshot,
  PluginCatalog,
  PluginCatalogEndpoint,
  PluginCategory,
  PluginConfig,
  PluginConfigValue,
  PluginField,
  PluginFieldOption,
  PluginFieldType,
};

export {
  /** Build a definition object (type-checked, terse). */
  definePlugin,
  registerPlugin,
} from "./plugins/loader";

/**
 * The store's rules, for panel code that has to agree with them: the console
 * (which renders the form), the admin API (which validates what came back from
 * it) and the verify script. The pure half lives in `plugins/catalog-shared.ts`.
 */
export {
  CONFIG_SCOPE_KEY,
  PLUGIN_CATEGORIES,
  PLUGIN_FIELD_TYPES,
  defaultConfig,
  describeConfigValue,
  fieldFor,
  isFilled,
  looksLikeEmail,
  looksLikeUrl,
  maskValue,
  missingRequired,
  normalizeConfig,
  sanitizeCatalog,
  scopeAllows,
  scopeStations,
  sortedCategories,
} from "./plugins/catalog-shared";
