/**
 * Site-wide default theme: one `settings` row (key: app_theme) holding a
 * ThemeConfig JSON blob, editable by admins from Admin → Server settings.
 *
 * Visitors can always override it for themselves (the cookie that the theme
 * studio writes); this row is what everyone else sees. Like the app
 * background, a missing or slow database falls back to the shipped default
 * instead of blocking the render.
 */
import { getSetting, setSetting } from "./settings";
import {
  DEFAULT_THEME_CONFIG,
  normalizeThemeConfig,
  parseThemeConfig,
  serializeThemeConfig,
  type ThemeConfig,
} from "./themes";

/** Never let a missing/slow database block a render — fall back to the default. */
async function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), ms);
      }),
    ]);
  } catch {
    return fallback;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function getAppTheme(): Promise<ThemeConfig> {
  return withTimeout(
    (async () => {
      const raw = await getSetting("app_theme");
      return parseThemeConfig(raw) ?? DEFAULT_THEME_CONFIG;
    })(),
    4000,
    DEFAULT_THEME_CONFIG
  );
}

export async function saveAppTheme(input: unknown): Promise<ThemeConfig> {
  const config = normalizeThemeConfig(input);
  await setSetting("app_theme", serializeThemeConfig(config));
  return config;
}

/** Drop the stored default so the install falls back to “Ember Dark”. */
export async function resetAppTheme(): Promise<ThemeConfig> {
  await setSetting("app_theme", "");
  return DEFAULT_THEME_CONFIG;
}
