/**
 * App-wide background storage: one `settings` row (key: app_background) holding
 * a BackgroundConfig JSON blob, editable by admins from Admin → Server settings.
 * Landing pages keep their own override inside the landing content blob.
 */
import { getSetting, setSetting } from "./settings";
import { DEFAULT_BACKGROUND, sanitizeBackground, type BackgroundConfig } from "./backgrounds";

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

export async function getAppBackground(): Promise<BackgroundConfig> {
  return withTimeout(
    (async () => {
      const raw = await getSetting("app_background");
      if (!raw) return DEFAULT_BACKGROUND;
      return sanitizeBackground(JSON.parse(raw));
    })(),
    4000,
    DEFAULT_BACKGROUND
  );
}

export async function saveAppBackground(input: unknown): Promise<BackgroundConfig> {
  const cfg = sanitizeBackground(input);
  await setSetting("app_background", JSON.stringify(cfg));
  return cfg;
}
