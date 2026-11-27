/**
 * Pure helpers behind listener "hype" and the station charts (src/lib/reactions.ts
 * does the database work). Nothing here touches the database or a request, so it
 * is cheap to call in a loop and — more importantly — checkable on its own:
 * `npx tsx scripts/verify-hype.ts` runs these against fixed inputs.
 *
 * The one idea worth keeping in mind: a chart row is identified by the
 * *normalised* track key, never by the raw string. Streaming servers report the
 * same song differently depending on the encoder, so "Artist - Title",
 * "artist — title" and "ARTIST – Title" have to collapse to a single row or the
 * chart is useless.
 */

/** Display copy is bounded — engine metadata is attacker-influenced input. */
export const MAX_TITLE = 200;
export const MAX_ARTIST = 120;
/** Longest board a caller may ask for. */
export const MAX_BOARD = 25;
/** Longest window a caller may ask for, in days. */
export const MAX_WINDOW_DAYS = 90;

export const HYPE_WINDOWS = [
  { key: "24h", label: "Last 24 hours", days: 1 },
  { key: "7d", label: "Last 7 days", days: 7 },
  { key: "30d", label: "Last 30 days", days: 30 },
] as const;

export type HypeWindowKey = (typeof HYPE_WINDOWS)[number]["key"];
export type HypeWindow = (typeof HYPE_WINDOWS)[number];

export const DEFAULT_WINDOW_KEY: HypeWindowKey = "7d";
export const DEFAULT_BOARD_LIMIT = 10;

/** The window named by `key`, falling back to the default one. */
export function hypeWindow(key?: string | null): HypeWindow {
  return HYPE_WINDOWS.find((w) => w.key === key) ?? HYPE_WINDOWS[1];
}

/** Clamp a caller-supplied day count (NaN/absent → `fallback`). */
export function clampDays(days: number, fallback = 7): number {
  if (!Number.isFinite(days)) return fallback;
  return Math.min(Math.max(Math.round(days), 1), MAX_WINDOW_DAYS);
}

/** Clamp a caller-supplied board size (NaN/absent → `fallback`). */
export function clampLimit(limit: number, fallback = DEFAULT_BOARD_LIMIT): number {
  if (!Number.isFinite(limit)) return fallback;
  return Math.min(Math.max(Math.round(limit), 1), MAX_BOARD);
}

/**
 * Trim, collapse whitespace and cut to length. Applied before anything is
 * stored or displayed, so a track title can never carry a newline or a
 * kilobyte of padding into the database or the page.
 */
export function cleanText(raw: string | null | undefined, max = MAX_TITLE): string {
  return (raw ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

/** One half of a track key: unaccented, unpunctuated, lower case, single-spaced. */
function keyPart(value?: string | null): string {
  return (value ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "") // strip combining accents: "Beyoncé" → "Beyonce"
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ") // "Don't Stop" → "don t stop"
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_TITLE);
}

/**
 * The identity of a track on a chart: `"<artist>|<title>"`, both normalised.
 * An empty artist is an empty first half, so a title-only row still keys
 * consistently.
 */
export function normalizeTrackKey(title: string, artist?: string | null): string {
  return `${keyPart(artist)}|${keyPart(title)}`;
}

export type PlayRow = { title: string; artist: string | null };

/** A chart row: `count` plays, or `count` distinct listeners for a hype board. */
export type BoardRow = { trackKey: string; title: string; artist: string; count: number };

/** A chart row with both numbers — what the charts page and the tabs render. */
export type MergedRow = {
  trackKey: string;
  title: string;
  artist: string;
  plays: number;
  hypes: number;
};

/** Highest count first; ties broken alphabetically so a chart never flickers. */
function byCountThenTitle(a: BoardRow, b: BoardRow): number {
  if (b.count !== a.count) return b.count - a.count;
  const at = a.title + a.artist;
  const bt = b.title + b.artist;
  return at === bt ? 0 : at < bt ? -1 : 1;
}

/** Resolve a row's key, tolerating a caller that only filled in title/artist. */
function keyOf(row: { trackKey?: string; title: string; artist?: string | null }): string {
  return row.trackKey || normalizeTrackKey(row.title, row.artist);
}

/**
 * Count plays per track. Track history stores one row per airing, so the input
 * is a flat list of titles and the output is the chart: "how often did we play
 * this song" with the same song counted once per key.
 */
export function aggregatePlays(rows: PlayRow[], limit = DEFAULT_BOARD_LIMIT): BoardRow[] {
  const map = new Map<string, BoardRow>();
  for (const row of rows) {
    const title = cleanText(row.title);
    if (!title) continue;
    const artist = cleanText(row.artist, MAX_ARTIST);
    const trackKey = normalizeTrackKey(title, artist);
    const found = map.get(trackKey);
    if (found) found.count += 1;
    else map.set(trackKey, { trackKey, title, artist, count: 1 });
  }
  return [...map.values()].sort(byCountThenTitle).slice(0, clampLimit(limit));
}

/**
 * Fold a board that may already be grouped (or may repeat a key) into a single
 * row per track, summing counts. Used on database output, where grouping
 * happens in SQL but the same track can still arrive twice.
 */
export function rankBoard(rows: BoardRow[], limit = DEFAULT_BOARD_LIMIT): BoardRow[] {
  const map = new Map<string, BoardRow>();
  for (const row of rows) {
    const trackKey = keyOf(row);
    const title = cleanText(row.title);
    const artist = cleanText(row.artist, MAX_ARTIST);
    const found = map.get(trackKey);
    if (found) {
      found.count += row.count;
      if (!found.title && title) found.title = title;
      if (!found.artist && artist) found.artist = artist;
    } else {
      map.set(trackKey, { trackKey, title, artist, count: row.count });
    }
  }
  return [...map.values()].sort(byCountThenTitle).slice(0, clampLimit(limit));
}

/**
 * Join the played board and the hyped board on the track key, so a chart row
 * carries both numbers even though they come from two different tables (and
 * two different time windows of activity).
 *
 * Ordering is "most hyped first, then most played": hype is the listener's
 * explicit opinion, plays are only what the AutoDJ chose.
 */
export function mergeBoards(
  plays: BoardRow[],
  hypes: BoardRow[],
  limit = DEFAULT_BOARD_LIMIT
): MergedRow[] {
  const map = new Map<string, MergedRow>();
  const put = (rows: BoardRow[], field: "plays" | "hypes") => {
    for (const row of rows) {
      const trackKey = keyOf(row);
      const title = cleanText(row.title);
      const artist = cleanText(row.artist, MAX_ARTIST);
      const found =
        map.get(trackKey) ?? ({ trackKey, title, artist, plays: 0, hypes: 0 } as MergedRow);
      found[field] += row.count;
      if (!found.title && title) found.title = title;
      if (!found.artist && artist) found.artist = artist;
      map.set(trackKey, found);
    }
  };
  put(plays, "plays");
  put(hypes, "hypes");

  return [...map.values()]
    .sort((a, b) => {
      if (b.hypes !== a.hypes) return b.hypes - a.hypes;
      if (b.plays !== a.plays) return b.plays - a.plays;
      const at = a.title + a.artist;
      const bt = b.title + b.artist;
      return at === bt ? 0 : at < bt ? -1 : 1;
    })
    .slice(0, clampLimit(limit));
}
