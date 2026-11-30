#!/usr/bin/env tsx
/**
 * The presets the Theme studio offers.
 *
 *   npx tsx scripts/verify-themes.ts
 *
 * Themes are data, so the interesting failures are the quiet ones: a preset that
 * is missing a surface token renders unpainted corners, a duplicate id makes the
 * studio pick the wrong swatch, a radius outside the scale breaks the slider, and
 * a palette that passes 3:1 for body text is unreadable long before anyone
 * reports it. These checks run every preset through the same emission path the
 * panel uses (`themeVariables`), so a malformed token fails here rather than in
 * somebody's admin session.
 */
import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_THEME_ID,
  MAX_RADIUS,
  MIN_RADIUS,
  THEMES,
  THEME_VAR_NAMES,
  contrastRatio,
  isHexColor,
  isThemeId,
  normalizeThemeConfig,
  themeById,
  themeExportCss,
  themeIds,
  themeVariables,
  type ThemePreset,
} from "../src/lib/themes";

let checks = 0;
let failures = 0;

function check(name: string, ok: boolean, detail?: string[]): void {
  checks += 1;
  if (ok) console.log(`  ok    ${name}`);
  else {
    failures += 1;
    console.error(`  FAIL  ${name}${detail?.length ? ` — ${detail.join(", ")}` : ""}`);
  }
}

function section(title: string): void {
  console.log(`\n${title}`);
}

function failing(pick: (t: ThemePreset) => boolean): string[] {
  return THEMES.filter((t) => !pick(t)).map((t) => t.id);
}

function vars(t: ThemePreset) {
  return themeVariables({ id: t.id, accent: null, radius: t.radius });
}

/** Colour tokens every preset must carry; the accent ramp fills the rest. */
const SURFACE_TOKENS = [
  "background",
  "background-raised",
  "background-panel",
  "border",
  "border-strong",
  "foreground",
  "muted",
  "ok",
  "placeholder",
  "scrollbar",
  "scrollbar-hover",
  "live-text",
  "danger-text",
] as const;

section("The preset list");

check("ids are unique and kebab-case", new Set(themeIds()).size === THEMES.length && THEMES.every((t) => /^[a-z0-9-]+$/.test(t.id)));
check(
  "the added presets are shipped",
  ["ocean", "grape", "terminal", "slate", "sand", "coffee", "neon", "rosewood", "sakura", "mint"].every(
    isThemeId
  )
);
check("the list matches the documented count", THEMES.length === 18, [`${THEMES.length} presets`]);
check(
  "every preset names itself and says what it is",
  THEMES.every((t) => t.name.trim().length > 2 && t.description.trim().length > 20)
);
check("modes are only dark or light", THEMES.every((t) => t.mode === "dark" || t.mode === "light"));
check("radii sit inside the studio's scale", THEMES.every((t) => t.radius >= MIN_RADIUS && t.radius <= MAX_RADIUS), failing((t) => t.radius >= MIN_RADIUS && t.radius <= MAX_RADIUS));

section("What each preset paints");

check(
  "every authored token is a hex colour",
  THEMES.every((t) => Object.values(t.tokens).every((v) => isHexColor(v))),
  failing((t) => Object.values(t.tokens).every((v) => isHexColor(v)))
);
check(
  "every surface token is present",
  THEMES.every((t) => SURFACE_TOKENS.every((k) => isHexColor(t.tokens[k]))),
  THEMES.filter((t) => !SURFACE_TOKENS.every((k) => isHexColor(t.tokens[k]))).map((t) => t.id)
);
check(
  "each preset resolves every managed variable",
  THEMES.every((t) => THEME_VAR_NAMES.every((n) => typeof vars(t)[n] === "string" && vars(t)[n] !== "")),
  failing((t) => THEME_VAR_NAMES.every((n) => typeof vars(t)[n] === "string" && vars(t)[n] !== ""))
);

section("Readability floors");

check(
  "body text is at least 7:1 on its background",
  THEMES.every((t) => contrastRatio(vars(t).foreground!, vars(t).background!) >= 7),
  THEMES.filter((t) => contrastRatio(vars(t).foreground!, vars(t).background!) < 7).map((t) => t.id)
);
check(
  "muted text is at least 4.5:1 on panels and background",
  THEMES.every(
    (t) =>
      contrastRatio(vars(t).muted!, vars(t)["background-panel"]!) >= 4.5 &&
      contrastRatio(vars(t).muted!, vars(t).background!) >= 4.5
  ),
  THEMES.filter((t) => contrastRatio(vars(t).muted!, vars(t)["background-panel"]!) < 4.5).map((t) => t.id)
);
check(
  "live and danger text stay readable on the background",
  THEMES.every(
    (t) => contrastRatio(vars(t)["live-text"]!, vars(t).background!) >= 4.5 && contrastRatio(vars(t)["danger-text"]!, vars(t).background!) >= 4.5
  ),
  THEMES.filter((t) => contrastRatio(vars(t)["live-text"]!, vars(t).background!) < 4.5).map((t) => t.id)
);
check(
  "a derived accent keeps white labels and its tint readable",
  // The two shipped palettes pin exact accent values by design (the original
  // hand-written CSS); every other preset relies on the derived ramp, which is
  // required to hit AA both ways.
  THEMES.filter((t) => !t.accentTokens).every(
    (t) => contrastRatio("#ffffff", vars(t)["ember-500"]!) >= 4.5 && contrastRatio(vars(t)["ember-400"]!, vars(t).background!) >= 4.5
  ),
  THEMES.filter(
    (t) => !t.accentTokens && (contrastRatio("#ffffff", vars(t)["ember-500"]!) < 4.5 || contrastRatio(vars(t)["ember-400"]!, vars(t).background!) < 4.5)
  ).map((t) => t.id)
);

section("Configs and exports");

check("every id survives the config sanitiser", THEMES.every((t) => normalizeThemeConfig({ id: t.id, accent: null, radius: t.radius }).id === t.id));
check("an unknown id falls back to the default", !isThemeId("no-such-theme") && themeById("no-such-theme").id === DEFAULT_THEME_ID);
check("the default preset still exists", isThemeId(DEFAULT_THEME_ID));
check("exported CSS names the preset it came from", THEMES.every((t) => themeExportCss({ id: t.id, accent: null, radius: t.radius }).includes(t.name)));

section("The studio picks them up without a UI change");

const studio = fs.readFileSync(path.join(process.cwd(), "src/components/theme-studio.tsx"), "utf8");
check("the preset grid is built from THEMES", studio.includes("{THEMES.map((t) =>"));
check("the swatch uses the preset's own surfaces", studio.includes("<Swatch config={{ id: t.id, accent: null, radius: t.radius }} />"));

console.log(`\n${checks} checks · ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
process.exit(failures === 0 ? 0 : 1);
