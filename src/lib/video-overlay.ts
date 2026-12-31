/**
 * Now-playing lower third for live-video stations.
 *
 * A video station's picture normally travels straight from the RTMP ingest to
 * the viewer, with no panel process in between, so the only place a lower third
 * can be burned in is an ffmpeg bridge the panel runs itself (see the overlay
 * bridge in src/lib/video.ts). This module holds the half that does not need
 * ffmpeg: the saved settings, the two lines of text, and the drawtext filter
 * the bridge passes on its command line.
 *
 * The text goes into a file instead of the filter string. A track title can
 * contain ':', '\'', '%' or commas, every one of which means something to
 * ffmpeg's filter parser; a text file takes the title as plain UTF-8 and ffmpeg
 * re-reads it while it runs (reload=1), so a new track shows up without
 * restarting the bridge.
 */
import fs from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { boolean, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { db } from "./db";
import { stations } from "./schema";
import { getNowPlaying } from "./nowplaying";
import { stationDir } from "./streams";
import type { StationRow } from "./types";

export type OverlayPosition = "bottom-left" | "bottom-center" | "bottom-right";
export type OverlayStyle = "dark" | "light";

export type OverlaySettings = {
  enabled: boolean;
  position: OverlayPosition;
  style: OverlayStyle;
  showArtist: boolean;
};

export const OVERLAY_POSITIONS: readonly OverlayPosition[] = [
  "bottom-left",
  "bottom-center",
  "bottom-right",
];

export const OVERLAY_DEFAULT: OverlaySettings = {
  enabled: false,
  position: "bottom-left",
  style: "dark",
  showArtist: true,
};

/**
 * One row per station, in this module rather than in schema.ts so the feature
 * stays in its own files. `enabled` defaults to false: burning text into a
 * picture costs CPU and changes what viewers see, so it is opt-in per station.
 */
export const streamOverlays = pgTable("stream_overlays", {
  stationId: uuid("station_id")
    .primaryKey()
    .references(() => stations.id, { onDelete: "cascade" }),
  enabled: boolean("enabled").notNull().default(false),
  position: text("position").notNull().default("bottom-left"),
  style: text("style").notNull().default("dark"),
  showArtist: boolean("show_artist").notNull().default(true),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export type OverlayRow = typeof streamOverlays.$inferSelect;

/** Saved settings with every unknown or missing value replaced by a safe default. */
export function normalizeOverlaySettings(
  row: Partial<Pick<OverlayRow, "enabled" | "position" | "style" | "showArtist">> | null | undefined
): OverlaySettings {
  if (!row) return { ...OVERLAY_DEFAULT };
  return {
    enabled: row.enabled === true,
    position: OVERLAY_POSITIONS.includes(row.position as OverlayPosition)
      ? (row.position as OverlayPosition)
      : OVERLAY_DEFAULT.position,
    style: row.style === "light" ? "light" : "dark",
    showArtist: row.showArtist !== false,
  };
}

export async function getOverlaySettings(stationId: string): Promise<OverlaySettings> {
  const rows = await db()
    .select()
    .from(streamOverlays)
    .where(eq(streamOverlays.stationId, stationId))
    .limit(1);
  return normalizeOverlaySettings(rows[0]);
}

export async function saveOverlaySettings(
  stationId: string,
  input: OverlaySettings
): Promise<OverlaySettings> {
  const clean = normalizeOverlaySettings(input);
  await db()
    .insert(streamOverlays)
    .values({
      stationId,
      enabled: clean.enabled,
      position: clean.position,
      style: clean.style,
      showArtist: clean.showArtist,
    })
    .onConflictDoUpdate({
      target: streamOverlays.stationId,
      set: {
        enabled: clean.enabled,
        position: clean.position,
        style: clean.style,
        showArtist: clean.showArtist,
        updatedAt: new Date(),
      },
    });
  return clean;
}

/**
 * The overlay settings for whichever station owns a stream key, or null when
 * no station has that key or the overlay is off. Used by the status poll, which
 * knows a stream key and an engine but not a station id.
 */
export async function overlayStationForStreamKey(
  streamKey: string
): Promise<{ stationId: string; settings: OverlaySettings } | null> {
  const rows = await db()
    .select({ id: stations.id, overlay: streamOverlays })
    .from(stations)
    .leftJoin(streamOverlays, eq(streamOverlays.stationId, stations.id))
    .where(eq(stations.streamKey, streamKey))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  const settings = normalizeOverlaySettings(row.overlay);
  return settings.enabled ? { stationId: row.id, settings } : null;
}

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

/** Where the bridge reads its two lines from — mode 0600, inside the station's own folder. */
export function overlayTextPath(stationId: string): string {
  return path.join(stationDir(stationId), "overlay.txt");
}

/** Keep one line to a length a lower third can show, and drop control characters. */
export function shortenOverlayLine(value: string | null | undefined, max = 80): string {
  if (!value) return "";
  // eslint-disable-next-line no-control-regex
  const flat = value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

/**
 * The two lines burned into the picture.
 *
 * A station that reports no title (a silent stream, or an engine that has none)
 * still gets its own name, so viewers see which station they are watching
 * rather than a stray '♪' with nothing after it.
 */
export function overlayText(input: {
  stationName: string;
  title?: string | null;
  artist?: string | null;
  showArtist?: boolean;
}): string {
  const title = shortenOverlayLine(input.title);
  const artist = input.showArtist === false ? "" : shortenOverlayLine(input.artist);
  if (!title) return shortenOverlayLine(input.stationName);
  const first = `♪ ${title}`;
  return artist ? `${first}\n${artist}` : first;
}

/**
 * Write the text file atomically: ffmpeg may be reading it at this instant, and
 * a half-written file would show half a title until the next track. A rename
 * within the same directory swaps the whole file in one step.
 */
export function writeOverlayText(stationId: string, text: string): void {
  const target = overlayTextPath(stationId);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(temp, text, { encoding: "utf8", mode: 0o600 });
  fs.renameSync(temp, target);
}

export function readOverlayText(stationId: string): string | null {
  try {
    return fs.readFileSync(overlayTextPath(stationId), "utf8");
  } catch {
    return null;
  }
}

/** Per-station throttle for the now-playing lookup behind the text file. */
const globalOv = globalThis as unknown as {
  __lsiOverlayTextAt?: Record<string, number>;
};
const TEXT_REFRESH_MS = 5_000;

/**
 * Re-read the station's now-playing title and update the text file when it
 * changed. Throttled because the video proxy calls it on manifest requests,
 * which a viewer's player makes every second or two; `force` skips the
 * throttle when the bridge is (re)started.
 */
export async function refreshOverlayText(
  stationId: string,
  opts: { force?: boolean } = {}
): Promise<{ text: string | null; title: string | null; artist: string | null }> {
  const seen = (globalOv.__lsiOverlayTextAt ??= {});
  const now = Date.now();
  if (!opts.force && seen[stationId] && now - seen[stationId] < TEXT_REFRESH_MS) {
    return { text: readOverlayText(stationId), title: null, artist: null };
  }
  seen[stationId] = now;

  const rows = await db()
    .select()
    .from(stations)
    .where(eq(stations.id, stationId))
    .limit(1);
  const st = rows[0];
  if (!st) return { text: null, title: null, artist: null };

  let title: string | null = null;
  let artist: string | null = null;
  try {
    const np = await getNowPlaying(st as unknown as StationRow);
    title = np.title;
    artist = np.artist;
  } catch {
    /* the engine did not answer — the station name stays in the lower third */
  }
  const settings = await getOverlaySettings(stationId);
  const text = overlayText({
    stationName: st.name,
    title,
    artist,
    showArtist: settings.showArtist,
  });
  if (readOverlayText(stationId) !== text) writeOverlayText(stationId, text);
  return { text, title, artist };
}

// ---------------------------------------------------------------------------
// ffmpeg drawtext
// ---------------------------------------------------------------------------

/**
 * A TrueType font for drawtext. Debian's ffmpeg has no built-in font: without a
 * real font file the filter fails to start the bridge, so this is checked
 * before ffmpeg is spawned and reported as a sentence the operator can act on.
 */
const FONT_CANDIDATES = [
  "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
  "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
  "/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf",
  "/usr/share/fonts/dejavu-sans-fonts/DejaVuSans-Bold.ttf",
  "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
  "/usr/share/fonts/liberation-sans/LiberationSans-Bold.ttf",
  "/usr/share/fonts/truetype/freefont/FreeSansBold.ttf",
];

export function overlayFontFile(exists: (file: string) => boolean = fs.existsSync): string | null {
  return FONT_CANDIDATES.find((file) => exists(file)) ?? null;
}

/**
 * Escape a value for one option inside ffmpeg's -vf argument.
 *
 * Two parser layers see the string: the filtergraph splits on ',' and ';' and
 * ends an option at ':' or '=', then drawtext unescapes what is left; '\\', ':' and
 * '%' are therefore the characters that need a backslash. Percent matters even
 * with expansion=none, because drawtext's option parser strips the backslash
 * before it looks at expansion.
 */
export function escapeFilterValue(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/:/g, "\\:").replace(/'/g, "\\'").replace(/%/g, "\\%");
}

/**
 * The drawtext filter that draws the lower third.
 *
 * `y=h-text_h-24` keeps the box a fixed distance above the bottom edge whatever
 * the video's height is, so the same settings work for a 720p and a 1080p
 * stream. `expansion=none` stops a title containing `%{...}` from being read as
 * a drawtext expression.
 */
export function buildOverlayFilter(input: {
  textFile: string;
  position: OverlayPosition;
  style: OverlayStyle;
  fontFile: string;
  fontSize?: number;
}): string {
  const fontSize = input.fontSize ?? 28;
  const margin = 24;
  const x =
    input.position === "bottom-center"
      ? "(w-text_w)/2"
      : input.position === "bottom-right"
        ? `w-text_w-${margin}`
        : `${margin}`;
  const light = input.style === "light";
  const options = [
    `fontfile=${escapeFilterValue(input.fontFile)}`,
    `textfile=${escapeFilterValue(input.textFile)}`,
    "reload=1",
    "expansion=none",
    `fontsize=${fontSize}`,
    `fontcolor=${light ? "black" : "white"}`,
    "box=1",
    `boxcolor=${light ? "white@0.75" : "black@0.55"}`,
    "boxborderw=12",
    "line_spacing=4",
    `x=${x}`,
    `y=h-text_h-${margin}`,
  ];
  return `drawtext=${options.join(":")}`;
}

/** True for a stream key that is safe to use as one directory name. */
export function isOverlayStreamKey(streamKey: string): boolean {
  return /^[A-Za-z0-9_-]+$/.test(streamKey);
}
