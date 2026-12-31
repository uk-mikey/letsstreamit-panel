/**
 * Best time to go live — a station's listeners as a weekday × hour picture,
 * so a DJ can pick a slot from numbers instead of a guess.
 *
 * Pure: this module only arranges the samples it is given. The Analytics page
 * reads `listener_stats` (the one-minute listener samples the scheduler records
 * while a station runs) and hands them here.
 *
 * Two conventions matter and both follow the rest of the panel:
 *   - Time is the station's own wall clock (`stations.timezone`, an IANA name),
 *     not the server's. A sample is placed by the date and hour it had in that
 *     zone, so the grid lines up with the Schedule tab and with the DJ's clock.
 *   - Weekdays are 0 = Monday … 6 = Sunday, the schedule convention, so "Tuesday
 *     18:00" means the same thing on both screens.
 */

export const HOURS = 24;
export const DAYS = 7;

/** Ranges the Analytics card offers; anything else falls back to the default. */
export const HEAT_WEEK_CHOICES = [2, 4, 8, 12] as const;
export const DEFAULT_HEAT_WEEKS = 4;

/**
 * Fewer samples than this in one cell is a coincidence, not a slot: one minute
 * of one evening would otherwise top the list on a quiet station.
 */
export const MIN_SLOT_SAMPLES = 3;

/** One listener sample as stored: when it was taken and what it counted. */
export type HeatSample = { ts: Date; listeners: number | null };

export type HeatCell = {
  /** 0 = Monday … 6 = Sunday, in the station's timezone. */
  weekday: number;
  /** 0–23, station time. */
  hour: number;
  /** Mean listeners across the samples in this cell (one decimal at most). */
  avgListeners: number;
  /** Highest sample seen in this cell. */
  peakListeners: number;
  /** 0 means no sample ever fell in this weekday/hour. */
  samples: number;
};

export type Heatmap = {
  /** Always 7 × 24 entries, index = weekday * 24 + hour, zero-filled. */
  cells: HeatCell[];
  /** Largest cell average; 0 when nothing was sampled. */
  maxAvg: number;
  totalSamples: number;
  weeks: number;
  timeZone: string;
};

export type BestSlot = HeatCell & { label: string; sentence: string };

const WEEKDAY_NAMES = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
] as const;

const WEEKDAY_SHORT = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

/**
 * Fill colours for the six intensity levels (0 = samples but nobody listening,
 * 1–5 = rising average). Ember orange with alpha, so the same values read on
 * the dark panel and on the light baseline.
 */
export const HEAT_COLORS = [
  "rgba(255, 106, 26, 0.10)",
  "rgba(255, 106, 26, 0.22)",
  "rgba(255, 106, 26, 0.40)",
  "rgba(255, 106, 26, 0.60)",
  "rgba(255, 106, 26, 0.80)",
  "rgba(255, 106, 26, 1)",
] as const;

export function weekdayName(weekday: number, short = false): string {
  const w = Math.min(DAYS - 1, Math.max(0, Math.trunc(weekday)));
  return short ? WEEKDAY_SHORT[w] : WEEKDAY_NAMES[w];
}

export function cellIndex(weekday: number, hour: number): number {
  return weekday * HOURS + hour;
}

/** "18:00–19:00"; the last hour of the day ends at 24:00, not 00:00. */
export function hourRange(hour: number): string {
  const h = Math.min(HOURS - 1, Math.max(0, Math.trunc(hour)));
  return `${String(h).padStart(2, "0")}:00–${String(h + 1).padStart(2, "0")}:00`;
}

/** "4" for 4.0, "4.5" for 4.5, "0.3" for 0.25 — at most one decimal. */
export function formatAvg(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function slotIn(ts: Date, timeZone: string): { weekday: number; hour: number } {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(ts);
  const part = (name: string) => Number(parts.find((p) => p.type === name)?.value);
  // The calendar date in that zone decides the weekday, not the server's clock.
  const weekday =
    (new Date(Date.UTC(part("year"), part("month") - 1, part("day"))).getUTCDay() + 6) % 7;
  const hour = ((part("hour") % 24) + 24) % 24;
  return { weekday, hour };
}

/**
 * Which weekday and hour a moment falls in for a station's timezone.
 * An unknown or empty IANA name falls back to UTC rather than failing a page.
 */
export function zonedSlot(ts: Date, timeZone: string): { weekday: number; hour: number } {
  const zone = timeZone && timeZone.trim() ? timeZone.trim() : "UTC";
  try {
    return slotIn(ts, zone);
  } catch {
    return slotIn(ts, "UTC");
  }
}

/** A range from the URL (or a number): one of the offered choices, else 4 weeks. */
export function normalizeHeatWeeks(raw: unknown): number {
  const n = typeof raw === "number" ? raw : Number.parseInt(String(raw ?? ""), 10);
  if (!Number.isFinite(n)) return DEFAULT_HEAT_WEEKS;
  return (HEAT_WEEK_CHOICES as readonly number[]).includes(n) ? n : DEFAULT_HEAT_WEEKS;
}

/**
 * Turn raw samples into the 7 × 24 grid.
 *
 * Every cell starts at zero samples so the caller can draw the whole week
 * without checking for gaps. Samples with no numeric listener count, a negative
 * count, or a time outside the window (older than `weeks` weeks, or after `now`)
 * are dropped. One-minute samples, so a mean is the right average; `peak` is
 * the highest single sample in that cell.
 */
export function buildHeatmap(
  samples: readonly HeatSample[],
  opts: { timeZone?: string; weeks?: number; now?: Date } = {}
): Heatmap {
  const now = opts.now ?? new Date();
  const asked = Number(opts.weeks);
  const weeks =
    Number.isFinite(asked) && asked >= 1 ? Math.min(Math.round(asked), 52) : DEFAULT_HEAT_WEEKS;
  const timeZone = opts.timeZone && opts.timeZone.trim() ? opts.timeZone.trim() : "UTC";
  const from = now.getTime() - weeks * 7 * 86_400_000;
  const until = now.getTime();

  const size = DAYS * HOURS;
  const sums = new Array<number>(size).fill(0);
  const peaks = new Array<number>(size).fill(0);
  const counts = new Array<number>(size).fill(0);
  let totalSamples = 0;

  for (const sample of samples) {
    const value = sample.listeners;
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) continue;
    const t = sample.ts instanceof Date ? sample.ts.getTime() : Number.NaN;
    if (!Number.isFinite(t) || t < from || t > until) continue;
    const { weekday, hour } = zonedSlot(sample.ts, timeZone);
    const i = cellIndex(weekday, hour);
    sums[i] += value;
    counts[i] += 1;
    if (value > peaks[i]) peaks[i] = value;
    totalSamples += 1;
  }

  const cells: HeatCell[] = [];
  for (let weekday = 0; weekday < DAYS; weekday++) {
    for (let hour = 0; hour < HOURS; hour++) {
      const i = cellIndex(weekday, hour);
      const n = counts[i];
      cells.push({
        weekday,
        hour,
        avgListeners: n > 0 ? Math.round((sums[i] / n) * 10) / 10 : 0,
        peakListeners: n > 0 ? peaks[i] : 0,
        samples: n,
      });
    }
  }

  const maxAvg = cells.reduce((m, c) => (c.avgListeners > m ? c.avgListeners : m), 0);

  return {
    cells,
    maxAvg: Math.round(maxAvg * 10) / 10,
    totalSamples,
    weeks,
    timeZone,
  };
}

/**
 * Colour band for a cell average against the busiest cell: 0 for "no listeners
 * or no data", 1–5 for rising averages. Always at least 1 for any positive
 * average, so a quiet but sampled slot never looks empty.
 */
export function heatLevel(value: number, max: number): number {
  if (!(value > 0) || !(max > 0)) return 0;
  const ratio = Math.min(1, value / max);
  return Math.min(5, Math.max(1, Math.ceil(ratio * 5)));
}

export function heatColor(level: number): string {
  const i = Math.min(5, Math.max(0, Math.trunc(level)));
  return HEAT_COLORS[i] ?? HEAT_COLORS[0];
}

/** "Tuesday, 18:00–19:00: about 12 listeners on average, peak 20." */
export function bestSlotSentence(
  cell: Pick<HeatCell, "weekday" | "hour" | "avgListeners" | "peakListeners">
): string {
  const avg = formatAvg(cell.avgListeners);
  const unit = cell.avgListeners === 1 ? "listener" : "listeners";
  return `${weekdayName(cell.weekday)}, ${hourRange(cell.hour)}: about ${avg} ${unit} on average, peak ${cell.peakListeners}.`;
}

/**
 * The slots worth considering, busiest average first. Only cells with at least
 * `minSamples` samples and a positive average qualify — a slot nobody has
 * listened in yet is not a recommendation. Ties break on peak, then sample
 * count, then earlier in the week, so the list is stable between page loads.
 */
export function bestSlots(
  heat: Heatmap,
  opts: { count?: number; minSamples?: number } = {}
): BestSlot[] {
  const count = Math.max(1, Math.min(10, Math.trunc(opts.count ?? 3)));
  const minSamples = Math.max(1, Math.trunc(opts.minSamples ?? MIN_SLOT_SAMPLES));
  return heat.cells
    .filter((c) => c.samples >= minSamples && c.avgListeners > 0)
    .sort(
      (a, b) =>
        b.avgListeners - a.avgListeners ||
        b.peakListeners - a.peakListeners ||
        b.samples - a.samples ||
        a.weekday - b.weekday ||
        a.hour - b.hour
    )
    .slice(0, count)
    .map((c) => ({
      ...c,
      label: `${weekdayName(c.weekday)} ${hourRange(c.hour)}`,
      sentence: bestSlotSentence(c),
    }));
}
