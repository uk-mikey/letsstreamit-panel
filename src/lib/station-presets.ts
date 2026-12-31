/**
 * Station presets — the starting points the "New station" form offers.
 *
 * A preset is not a station. It is a small bundle of choices a brand-new
 * station starts with: a public theme and accent, a directory genre and
 * tagline, whether the shoutbox starts on, a few empty starter playlists with
 * AutoDJ rotation rules, and a handful of open show slots in the weekly
 * schedule.
 *
 * Nothing here creates audio or media: the playlists start empty, so the AutoDJ
 * stays quiet until the owner uploads tracks, exactly like a blank station.
 * The presets never name an engine, a port, a mount or a password — those stay
 * the caller's choice, so a preset cannot send a station to a server the host
 * did not install.
 *
 * Pure and client-safe (only the theme catalogue is imported), so the create
 * form can preview a preset and the server applies the very same definition
 * through `presetById` / `presetShows` (src/lib/stations.ts).
 */
import { isThemeId, themeById } from "./themes";

/** shows.day_of_week: 0 = Monday … 6 = Sunday. */
export const PRESET_DAY_NAMES = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
] as const;

export type PresetScheduleSlot = {
  title: string;
  description?: string;
  /** Days the slot runs on; 0 = Monday … 6 = Sunday. */
  days: number[];
  /** Station-local time, "HH:MM". 24:00 is the end of the day. */
  start: string;
  end: string;
};

export type PresetPlaylist = {
  /** Playlist name (playlists.name, 1–60 characters). */
  name: string;
  /** Relative share of the AutoDJ's picks this playlist gets (1–100). */
  weight: number;
};

export type StationPreset = {
  id: string;
  name: string;
  description: string;
  /** An id from THEMES in src/lib/themes.ts. */
  theme: string;
  /** Hex accent for the station's public page (matches the theme's accent). */
  accent: string;
  /** Public directory genre (stations.genre). */
  genre: string;
  /** Landing-page tagline (stations.tagline). */
  tagline: string;
  /** Recommended AutoDJ switch — the form starts on it; the owner can change it. */
  autodj: boolean;
  /** Whether the listener shoutbox starts on (pre-moderated, as always). */
  chatEnabled: boolean;
  playlists: PresetPlaylist[];
  schedule: PresetScheduleSlot[];
};

/**
 * The presets offered when creating a station. Accents match the themes'
 * own accents in THEMES (src/lib/themes.ts); scripts/verify-station-presets.ts
 * checks that and the other limits below through the same helpers the server
 * uses, so a typo in a preset fails there instead of in a new station.
 */
export const STATION_PRESETS: StationPreset[] = [
  {
    id: "lofi",
    name: "Lofi & chill",
    description: "Mellow beats around the clock: a coffee-toned page, slow rotation and late-night slots.",
    theme: "coffee",
    accent: "#e8a33c",
    genre: "Lofi",
    tagline: "Mellow beats around the clock.",
    autodj: true,
    chatEnabled: false,
    playlists: [
      { name: "Lofi rotation", weight: 70 },
      { name: "Late-night chill", weight: 30 },
    ],
    schedule: [
      {
        title: "Lofi mornings",
        description: "Gentle beats to start the day.",
        days: [0, 1, 2, 3, 4],
        start: "08:00",
        end: "11:00",
      },
      {
        title: "Study session",
        description: "Two hours of focus music.",
        days: [2],
        start: "19:00",
        end: "22:00",
      },
      {
        title: "Late-night chill",
        description: "Slow tracks until midnight.",
        days: [4, 5],
        start: "22:00",
        end: "24:00",
      },
    ],
  },
  {
    id: "news-talk",
    name: "News & talk",
    description: "A daylight look for a spoken-word station: bulletin and interview playlists, weekday news slots.",
    theme: "slate",
    accent: "#1d4ed8",
    genre: "News & talk",
    tagline: "News, interviews and talk, all day.",
    autodj: true,
    chatEnabled: true,
    playlists: [
      { name: "News beds", weight: 60 },
      { name: "Interview archive", weight: 40 },
    ],
    schedule: [
      {
        title: "Morning news",
        description: "Headlines and the day ahead.",
        days: [0, 1, 2, 3, 4],
        start: "07:00",
        end: "09:00",
      },
      {
        title: "Midday phone-in",
        description: "Listeners call in with their views.",
        days: [0, 1, 2, 3, 4],
        start: "12:00",
        end: "14:00",
      },
      {
        title: "Evening round-up",
        description: "The day's stories in one hour.",
        days: [0, 1, 2, 3, 4],
        start: "17:00",
        end: "19:00",
      },
    ],
  },
  {
    id: "edm",
    name: "EDM club",
    description: "A neon club look with a peak-time rotation and weekend club-night slots.",
    theme: "neon",
    accent: "#e879f9",
    genre: "EDM",
    tagline: "Club energy, every night.",
    autodj: true,
    chatEnabled: true,
    playlists: [
      { name: "Peak-time bangers", weight: 60 },
      { name: "Warm-up grooves", weight: 25 },
      { name: "After-hours", weight: 15 },
    ],
    schedule: [
      {
        title: "Friday club night",
        description: "The weekend starts here.",
        days: [4],
        start: "21:00",
        end: "24:00",
      },
      {
        title: "Saturday club night",
        description: "Peak-time mix, all the way to midnight.",
        days: [5],
        start: "21:00",
        end: "24:00",
      },
      {
        title: "Sunday warm-up",
        description: "Laid-back grooves before the week starts.",
        days: [6],
        start: "18:00",
        end: "21:00",
      },
    ],
  },
  {
    id: "community",
    name: "Community radio",
    description: "A warm sunset look for a local station: local-music and request playlists, weekday breakfast and a Saturday community hour.",
    theme: "sunset",
    accent: "#fb7185",
    genre: "Community",
    tagline: "Local voices, local music.",
    autodj: true,
    chatEnabled: true,
    playlists: [
      { name: "Local music", weight: 70 },
      { name: "Request hour", weight: 30 },
    ],
    schedule: [
      {
        title: "Breakfast show",
        description: "Local voices to start the day.",
        days: [0, 1, 2, 3, 4],
        start: "07:00",
        end: "10:00",
      },
      {
        title: "Community hour",
        description: "News from local groups and events.",
        days: [5],
        start: "10:00",
        end: "12:00",
      },
    ],
  },
  {
    id: "classical",
    name: "Classical & jazz",
    description: "A calm paper look for long-play music: gentle morning classics and a Sunday concert slot.",
    theme: "paper",
    accent: "#c2410c",
    genre: "Classical & jazz",
    tagline: "Timeless works, calm company.",
    autodj: true,
    chatEnabled: false,
    playlists: [
      { name: "Morning classics", weight: 70 },
      { name: "Jazz after dark", weight: 30 },
    ],
    schedule: [
      {
        title: "Morning classics",
        description: "Symphonies and chamber works to start the day.",
        days: [0, 1, 2, 3, 4],
        start: "06:00",
        end: "09:00",
      },
      {
        title: "Sunday concert",
        description: "A full concert recording, without breaks.",
        days: [6],
        start: "19:00",
        end: "21:00",
      },
    ],
  },
];

/** The preset with this id, or null for an unknown or empty one. */
export function presetById(id: string | null | undefined): StationPreset | null {
  if (!id) return null;
  const key = id.trim().toLowerCase();
  return STATION_PRESETS.find((p) => p.id === key) ?? null;
}

/**
 * "HH:MM" → minutes from midnight. 24:00 is the end of the day (1440); anything
 * else outside 00:00–23:59, or malformed, is null. Pure, so the server and the
 * preview agree on what a clock string means.
 */
export function parsePresetClock(value: string | null | undefined): number | null {
  if (typeof value !== "string") return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const hours = Number(m[1]);
  const minutes = Number(m[2]);
  if (minutes > 59) return null;
  if (hours === 24 && minutes === 0) return 1440;
  if (hours > 23) return null;
  return hours * 60 + minutes;
}

/** Minutes from midnight → "HH:MM" (1440 → "24:00"). */
export function formatPresetClock(total: number): string {
  const t = Math.max(0, Math.min(1440, Math.floor(total)));
  const h = Math.floor(t / 60);
  const m = t % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** One dated row of the weekly schedule (shows table shape, before insert). */
export type PresetShow = {
  title: string;
  description: string;
  day: number;
  startMinute: number;
  endMinute: number;
};

/**
 * Expand a preset's schedule slots into weekly `shows` rows (one per day a
 * slot runs on). Slots with an unreadable clock, an end that is not after the
 * start, or no valid weekday are skipped here rather than stored broken; the
 * verify script asserts no preset actually has one.
 */
export function presetShows(preset: StationPreset): PresetShow[] {
  const rows: PresetShow[] = [];
  for (const slot of preset.schedule) {
    const startMinute = parsePresetClock(slot.start);
    const endMinute = parsePresetClock(slot.end);
    if (startMinute === null || endMinute === null || endMinute <= startMinute) continue;
    const title = slot.title.trim().slice(0, 80);
    if (!title) continue;
    const days = [...new Set(slot.days)].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
    for (const day of days) {
      rows.push({
        title,
        description: (slot.description ?? "").trim().slice(0, 240),
        day,
        startMinute,
        endMinute,
      });
    }
  }
  return rows;
}

/** One starter playlist after sanitising (what the server will really insert). */
export type PresetPlaylistPlan = { name: string; weight: number };

/** The preset's starter playlists, cleaned the way the server writes them. */
export function presetPlaylists(preset: StationPreset): PresetPlaylistPlan[] {
  const seen = new Set<string>();
  const out: PresetPlaylistPlan[] = [];
  for (const pl of preset.playlists) {
    const name = pl.name.trim().slice(0, 60);
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    const weight = Number.isFinite(pl.weight) ? Math.floor(pl.weight) : 1;
    out.push({ name, weight: Math.max(1, Math.min(100, weight)) });
  }
  return out;
}

/** A preset's theme id, falling back to the shipped default for an unknown id. */
export function presetThemeId(preset: StationPreset): string {
  return isThemeId(preset.theme) ? preset.theme : "ember-dark";
}

/** Everything picking a preset will do, for the create form's preview. */
export type PresetPlan = {
  id: string;
  name: string;
  description: string;
  themeId: string;
  themeName: string;
  accent: string;
  genre: string;
  tagline: string;
  autodj: boolean;
  chatEnabled: boolean;
  playlists: PresetPlaylistPlan[];
  shows: (PresetShow & { dayName: string; start: string; end: string })[];
};

export function presetPlan(preset: StationPreset): PresetPlan {
  const themeId = presetThemeId(preset);
  return {
    id: preset.id,
    name: preset.name,
    description: preset.description,
    themeId,
    themeName: themeById(themeId).name,
    accent: preset.accent,
    genre: preset.genre,
    tagline: preset.tagline,
    autodj: preset.autodj,
    chatEnabled: preset.chatEnabled,
    playlists: presetPlaylists(preset),
    shows: presetShows(preset).map((row) => ({
      ...row,
      dayName: PRESET_DAY_NAMES[row.day] ?? "",
      start: formatPresetClock(row.startMinute),
      end: formatPresetClock(row.endMinute),
    })),
  };
}

/**
 * One plain sentence about what a preset sets up — the line under the picker
 * in the create form. Counts come from the sanitised plan, so it never promises
 * a playlist the server would drop.
 */
export function presetSummary(preset: StationPreset): string {
  const plan = presetPlan(preset);
  const playlists = plan.playlists.length;
  const shows = plan.shows.length;
  const parts = [
    `${plan.themeName} theme`,
    `${playlists} starter playlist${playlists === 1 ? "" : "s"}`,
    `${shows} open show slot${shows === 1 ? "" : "s"}`,
    plan.chatEnabled ? "shoutbox on (pre-moderated)" : "shoutbox off",
  ];
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}.`;
}
