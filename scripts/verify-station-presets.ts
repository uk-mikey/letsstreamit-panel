#!/usr/bin/env tsx
/**
 * Station presets (src/lib/station-presets.ts).
 *
 *   npx tsx scripts/verify-station-presets.ts
 *
 * A preset is copy the create form previews and the server applies — nothing
 * crashes when one is wrong, it just creates a station with a theme id that
 * does not exist, a show that ends before it starts, two slots on top of each
 * other, or a playlist the server would silently trim. These checks run every
 * preset through the same helpers createStation uses, plus the clock, expansion
 * and sanitiser edge cases.
 */
import fs from "node:fs";
import { accentRamp, isThemeId, parseThemeConfig, serializeThemeConfig, stationTheme, themeById } from "../src/lib/themes";
import {
  PRESET_DAY_NAMES,
  STATION_PRESETS,
  formatPresetClock,
  parsePresetClock,
  presetById,
  presetPlan,
  presetPlaylists,
  presetShows,
  presetSummary,
  presetThemeId,
  type StationPreset,
} from "../src/lib/station-presets";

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

function read(rel: string): string {
  return fs.readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
}

/* --------------------------------------------------------------------------- */
console.log("The preset library");

const source = read("src/lib/station-presets.ts");
check(
  "is client-safe (only the theme catalogue is imported, no database, no fs)",
  !/from "\.\/(db|schema|settings|stations|themes-something)"/.test(source) &&
    !/from "node:/.test(source) &&
    !/from "\.\/db"/.test(source)
);
check("has at least four presets", STATION_PRESETS.length >= 4, [`${STATION_PRESETS.length} defined`]);
for (const wanted of ["lofi", "news-talk", "edm", "community"]) {
  check(`includes the '${wanted}' preset`, presetById(wanted) !== null);
}
check(
  "every preset id is unique and lowercase-with-dashes",
  new Set(STATION_PRESETS.map((p) => p.id)).size === STATION_PRESETS.length &&
    STATION_PRESETS.every((p) => /^[a-z0-9]+(-[a-z0-9]+)*$/.test(p.id))
);

/* --------------------------------------------------------------------------- */
console.log("\nEvery preset is valid");

for (const preset of STATION_PRESETS) {
  const where = `preset '${preset.id}'`;
  check(`${where}: has a name, description and tagline`, preset.name.trim().length > 0 && preset.description.trim().length > 0 && preset.tagline.trim().length > 0);
  check(`${where}: name is 1–60 characters`, preset.name.length >= 1 && preset.name.length <= 60, [`${preset.name.length}`]);
  check(`${where}: theme id exists in THEMES`, isThemeId(preset.theme), [preset.theme]);
  check(`${where}: accent is the theme's own accent`, /^#[0-9a-f]{6}$/i.test(preset.accent) && themeById(preset.theme).accent.toLowerCase() === preset.accent.toLowerCase(), [`${preset.accent} vs ${themeById(preset.theme).accent}`]);
  check(`${where}: theme is not the shipped default (a preset should look like something)`, preset.theme !== "ember-dark");
  check(`${where}: genre fits the directory column`, preset.genre.trim().length > 0 && preset.genre.length <= 60, [`${preset.genre.length}`]);
  check(`${where}: has at least one starter playlist`, preset.playlists.length >= 1);
  const playlistNames = presetPlaylists(preset).map((p) => p.name);
  check(`${where}: playlist names are unique (after trimming)`, new Set(playlistNames.map((n) => n.toLowerCase())).size === playlistNames.length, playlistNames);
  check(`${where}: playlist names are 1–60 characters`, preset.playlists.every((p) => p.name.trim().length >= 1 && p.name.trim().length <= 60));
  check(`${where}: playlist weights are whole numbers 1–100`, preset.playlists.every((p) => Number.isInteger(p.weight) && p.weight >= 1 && p.weight <= 100), preset.playlists.map((p) => `${p.weight}`));
  check(`${where}: has at least one open show slot`, preset.schedule.length >= 1);
  check(`${where}: show titles are 1–80 characters`, preset.schedule.every((s) => s.title.trim().length >= 1 && s.title.trim().length <= 80));
  check(`${where}: every slot has a valid weekday list`, preset.schedule.every((s) => Array.isArray(s.days) && s.days.length > 0 && s.days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)));
  check(`${where}: every slot has readable clocks and ends after it starts`, preset.schedule.every((s) => {
    const a = parsePresetClock(s.start);
    const b = parsePresetClock(s.end);
    return a !== null && b !== null && b > a;
  }), preset.schedule.map((s) => `${s.start}–${s.end}`));

  // Overlap: two rows on the same weekday must not share a minute.
  const rows = presetShows(preset);
  const overlaps: string[] = [];
  for (let d = 0; d < 7; d++) {
    const day = rows.filter((r) => r.day === d).sort((a, b) => a.startMinute - b.startMinute);
    for (let i = 1; i < day.length; i++) {
      if (day[i].startMinute < day[i - 1].endMinute) overlaps.push(`${PRESET_DAY_NAMES[d]}: ${day[i - 1].title} / ${day[i].title}`);
    }
  }
  check(`${where}: open show slots do not overlap`, overlaps.length === 0, overlaps);

  // What createStation will really store for the look.
  const themeId = presetThemeId(preset);
  const stored = serializeThemeConfig({ id: themeId, accent: null, radius: themeById(themeId).radius });
  const parsed = parseThemeConfig(stored);
  const resolved = stationTheme(stored, preset.accent);
  check(`${where}: stored theme survives the round trip and resolves to the chosen preset`, parsed?.id === themeId && parsed?.accent === null && resolved.preset.id === themeId && resolved.themed === true);
  // An unset theme accent means "the theme's own colour": the public page then
  // draws the ramp of the preset's accent in the theme's mode (light/dark).
  check(
    `${where}: public page draws the ramp of the theme's own accent in the theme's mode`,
    resolved.preset.accent.toLowerCase() === preset.accent.toLowerCase() &&
      resolved.ramps.accent.toLowerCase() === accentRamp(preset.accent, resolved.preset.mode)["ember-500"].toLowerCase(),
    [`${resolved.ramps.accent}`]
  );

  const plan = presetPlan(preset);
  check(`${where}: plan names the theme and counts match`, plan.themeId === themeId && plan.themeName === themeById(themeId).name && plan.playlists.length === presetPlaylists(preset).length && plan.shows.length === rows.length && plan.id === preset.id);
  const summary = presetSummary(preset);
  check(`${where}: summary is one plain sentence naming the theme and counts`, summary.endsWith(".") && summary.includes(plan.themeName) && summary.includes(`${plan.playlists.length} starter playlist`) && summary.includes(`${plan.shows.length} open show slot`), [summary]);
}

/* --------------------------------------------------------------------------- */
console.log("\nClock parsing and formatting");

check("'00:00' is midnight", parsePresetClock("00:00") === 0);
check("'23:59' is the last minute", parsePresetClock("23:59") === 23 * 60 + 59);
check("'24:00' is the end of the day", parsePresetClock("24:00") === 1440);
check("'7:05' is accepted", parsePresetClock("7:05") === 7 * 60 + 5);
check("'24:01' is refused", parsePresetClock("24:01") === null);
check("'12:60' is refused", parsePresetClock("12:60") === null);
check("'noon' and '' are refused", parsePresetClock("noon") === null && parsePresetClock("") === null);
check("formatting round-trips every preset clock", STATION_PRESETS.every((p) => p.schedule.every((s) => formatPresetClock(parsePresetClock(s.start) ?? -1) === (s.start.length === 4 ? `0${s.start}` : s.start) && formatPresetClock(parsePresetClock(s.end) ?? -1) === s.end)));
check("formatting clamps to 00:00–24:00", formatPresetClock(-5) === "00:00" && formatPresetClock(9999) === "24:00" && formatPresetClock(1440) === "24:00");

/* --------------------------------------------------------------------------- */
console.log("\nSanitisers");

const fake: StationPreset = {
  id: "fake",
  name: "Fake",
  description: "Test only.",
  theme: "no-such-theme",
  accent: "#000000",
  genre: "Test",
  tagline: "Test.",
  autodj: false,
  chatEnabled: false,
  playlists: [
    { name: "  Rotation  ", weight: 500 },
    { name: "rotation", weight: 10 },
    { name: "", weight: 1 },
    { name: "Second", weight: -3 },
  ],
  schedule: [
    { title: "Good", days: [0, 6], start: "08:00", end: "09:00" },
    { title: "Backwards", days: [1], start: "10:00", end: "09:00" },
    { title: "Unreadable", days: [2], start: "noon", end: "13:00" },
    { title: "Zero length", days: [3], start: "10:00", end: "10:00" },
    { title: "Bad days", days: [7, -1, 1.5], start: "10:00", end: "11:00" },
    { title: "   ", days: [4], start: "10:00", end: "11:00" },
  ],
};

check("unknown theme id falls back to the shipped default", presetThemeId(fake) === "ember-dark");
check(
  "starter playlists are trimmed, de-duplicated, and weights clamped to 1–100",
  JSON.stringify(presetPlaylists(fake)) === JSON.stringify([{ name: "Rotation", weight: 100 }, { name: "Second", weight: 1 }]),
  [JSON.stringify(presetPlaylists(fake))]
);
const fakeShows = presetShows(fake);
check(
  "only valid slots expand, one row per weekday",
  fakeShows.length === 2 && fakeShows.every((s) => s.title === "Good" && s.startMinute === 480 && s.endMinute === 540) && fakeShows.map((s) => s.day).join(",") === "0,6",
  [JSON.stringify(fakeShows)]
);
check("an unknown preset id is null, a known one ignores case and spaces", presetById("nope") === null && presetById("") === null && presetById(" LOFI ")?.id === "lofi");

/* --------------------------------------------------------------------------- */
console.log("\nWiring");

const stations = read("src/lib/stations.ts");
const route = read("src/app/api/stations/route.ts");
const form = read("src/components/station-controls.tsx");
const page = read("src/app/dashboard/page.tsx");
const api = read("src/app/api/station-presets/route.ts");
check("createStation accepts a preset and refuses an unknown one before allocating", stations.includes("preset?: string;") && stations.includes("presetById(presetId)") && stations.includes("That station preset does not exist.") && stations.indexOf("That station preset does not exist.") < stations.indexOf("await allocatePort("));
check("the preset's look is written with the station row", /insert\(stations\)[\s\S]{0,600}presetTheme/.test(stations) && stations.includes("serializeThemeConfig("));
check("starter content is one transaction that creates playlists, rules and open shows", stations.includes("applyStationPreset") && /transaction\(async \(tx\) => \{[\s\S]{0,1200}insert\(playlists\)[\s\S]{0,600}insert\(rotationRules\)[\s\S]{0,800}insert\(shows\)/.test(stations) && stations.includes("userId: null"));
check("a preset failure after creation is logged, not thrown", /catch \(err\) \{[\s\S]{0,200}preset setup failed/.test(stations));
check("the create route forwards a string preset and ignores other types", route.includes("preset?: string;") && route.includes("typeof body.preset === \"string\" && body.preset.trim() ? body.preset.trim() : undefined"));
check("the form offers Blank plus each preset, previews it, and sends the id", form.includes("presets = []") && form.includes("<option value=\"\">Blank station</option>") && form.includes("presetSummary(chosenPreset)") && form.includes("...(presetId ? { preset: presetId } : {})"));
check("the dashboard passes the catalogue to both create forms", (page.match(/presets=\{STATION_PRESETS\}/g) ?? []).length === 2 && page.includes("import { STATION_PRESETS } from \"@/lib/station-presets\""));
check("GET /api/station-presets answers signed-in users only", api.includes("requireUserApi()") && api.includes("STATION_PRESETS.map(presetPlan)") && api.includes("isResponse(user)"));

console.log(`\n${checks} checks · ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
process.exit(failures === 0 ? 0 : 1);
