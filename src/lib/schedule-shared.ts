/**
 * Schedule rules that are pure enough to run anywhere: which show is on air,
 * which starts next, and what the upcoming list looks like.
 *
 * Split out of src/lib/schedule.ts (which owns the database read) for the same
 * reason src/lib/site-shared.ts exists: a page that only needs to *render* a
 * schedule must not import `pg`. src/lib/schedule.ts re-exports everything here,
 * so `import { nextShow } from "@/lib/schedule"` keeps working unchanged.
 *
 * Times are minutes from local midnight and weekdays are 0=Monday .. 6=Sunday —
 * the convention the whole panel uses, so the DJ website and the dashboard
 * schedule tab can never disagree about what "Up next" means.
 */

export type ShowLike = {
  id: string;
  title: string;
  description: string;
  dayOfWeek: number;
  startMinute: number;
  endMinute: number;
  djName?: string | null;
  timezone?: string;
  /** Offered to the crew: no presenter, and the owner opened the slot. */
  openToCrew?: boolean;
};

/**
 * True when a slot is on the open shift board: the owner marked it open and it
 * still has no presenter. A slot whose presenter's account was deleted is
 * unassigned but NOT open until the owner chooses to offer it.
 */
export function isOpenShift(show: { openToCrew?: boolean; userId?: string | null }): boolean {
  return show.openToCrew === true && !show.userId;
}

export const DAY_NAMES = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
] as const;

/** Day-of-week matching the schedule convention: 0=Monday .. 6=Sunday. */
export function scheduleDow(d: Date): number {
  return (d.getDay() + 6) % 7;
}

/** Minutes since local midnight. */
export function minutesOfDay(d: Date): number {
  return d.getHours() * 60 + d.getMinutes();
}

/** Wall-clock schedule coordinates in an IANA station timezone. Legacy callers retain local time. */
export function scheduleClock(now: Date, timezone?: string): { dow: number; minute: number; year: number; month: number; day: number } {
  if (!timezone) return { dow: scheduleDow(now), minute: minutesOfDay(now), year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() };
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const part = (name: string) => Number(parts.find((p) => p.type === name)?.value);
  const year = part("year"), month = part("month"), day = part("day");
  return { dow: (new Date(Date.UTC(year, month - 1, day)).getUTCDay() + 6) % 7, minute: part("hour") * 60 + part("minute"), year, month, day };
}

/** The show currently airing (if any). Shows never cross midnight.
 * Missing spring-forward wall times do not air; repeated fall-back times match both occurrences.
 */
export function currentShow<T extends ShowLike>(list: T[], now = new Date()): T | null {
  return list.find((s) => {
    const clock = scheduleClock(now, s.timezone);
    return s.dayOfWeek === clock.dow && clock.minute >= s.startMinute && clock.minute < s.endMinute;
  }) ?? null;
}

/**
 * The next show starting after `now` (soonest first, wrapping the week). A show
 * that started earlier today is a *past* occurrence, so it is not the next one.
 */
export function nextShow<T extends ShowLike>(list: T[], now = new Date()): T | null {
  return upcomingShows(list, now, list.length)[0]?.show ?? null;
}

/**
 * The weekly schedule as a listener wants to read it: every show with its next
 * occurrence, soonest first, wrapping into next week.
 *
 * `daysAhead` counts midnights crossed rather than elapsed minutes divided by
 * 1440, so a 01:00 show read at 23:00 says "tomorrow" instead of "later today".
 */
export function upcomingShows<T extends ShowLike>(
  list: T[],
  now = new Date(),
  limit = 6
): { show: T; delta: number; daysAhead: number }[] {
  return list
    .map((show) => {
      const { dow, minute } = scheduleClock(now, show.timezone);
      let wallDelta = (show.dayOfWeek - dow) * 1440 + (show.startMinute - minute);
      if (wallDelta <= 0) wallDelta += 7 * 1440;
      let daysAhead = Math.floor((minute + wallDelta) / 1440);
      let delta = wallDelta;
      if (show.timezone) {
        const clock = scheduleClock(now, show.timezone);
        for (let week = 0; week < 3; week++) {
          const date = new Date(Date.UTC(clock.year, clock.month - 1, clock.day + daysAhead));
          const candidates = wallTimeInstants(date, show.startMinute, show.timezone).filter((d) => d.getTime() > now.getTime());
          if (candidates.length) { delta = (candidates[0].getTime() - now.getTime()) / 60000; break; }
          daysAhead += 7; // A nonexistent spring-forward time is skipped, never silently shifted.
        }
      }
      return { show, delta, daysAhead };
    })
    .sort((a, b) => a.delta - b.delta || a.show.startMinute - b.show.startMinute)
    .slice(0, Math.max(0, limit));
}

/** Resolve a station wall time to its possible instants (zero on DST gaps, two on folds). */
export function wallTimeInstants(date: Date, minute: number, timezone: string): Date[] {
  const target = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), Math.floor(minute / 60), minute % 60);
  const offsets = new Set<number>();
  for (const hours of [-36, -12, 0, 12, 36]) {
    const sample = new Date(target + hours * 3600000);
    const clock = scheduleClock(sample, timezone);
    offsets.add(Date.UTC(clock.year, clock.month - 1, clock.day, Math.floor(clock.minute / 60), clock.minute % 60) - sample.getTime());
  }
  return [...offsets].map((offset) => new Date(target - offset)).filter((candidate) => {
    const c = scheduleClock(candidate, timezone);
    return c.year === date.getUTCFullYear() && c.month === date.getUTCMonth() + 1 && c.day === date.getUTCDate() && c.minute === minute;
  }).sort((a, b) => a.getTime() - b.getTime());
}

/** "later today" / "tomorrow" / "in 3 days" for an `upcomingShows` entry. */
export function startsInLabel(daysAhead: number): string {
  if (daysAhead <= 0) return "later today";
  if (daysAhead === 1) return "tomorrow";
  return `in ${daysAhead} days`;
}

export function fmtMinute(m: number): string {
  const h = Math.floor(m / 60);
  const min = m % 60;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}
