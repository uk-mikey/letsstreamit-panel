import { asc, eq, sql } from "drizzle-orm";
import { db } from "./db";
import { shows, users, stations } from "./schema";
import { isOpenShift, scheduleClock, startsInLabel, upcomingShows } from "./schedule-shared";

/**
 * DJ show schedule (F6/F8): weekly recurring shows and the iCal export so
 * listeners can subscribe in their calendar app.
 *
 * The *rules* — which show is on air, which starts next, what the upcoming list
 * looks like — live in src/lib/schedule-shared.ts and are re-exported here, so
 * the DJ website and the dashboard schedule tab answer those questions with one
 * implementation while only this module touches the database.
 *
 * Times are wall-clock minutes in each station's configured IANA timezone.
 * The calendar feed uses TZID so weekly recurrences retain their local time across DST.
 */

export * from "./schedule-shared";

export type ShowRow = typeof shows.$inferSelect;

export type ShowWithDj = ShowRow & {
  djName: string | null;
  djBio: string | null;
  timezone?: string;
  /** Open shift board (migration 0057). Read by raw SQL because the drizzle
   *  table in schema.ts does not carry these two columns. */
  openToCrew: boolean;
  claimedAt: Date | null;
};

export async function stationShows(stationId: string): Promise<ShowWithDj[]> {
  const rows = await db()
    .select({
      show: shows,
      djName: users.name,
      djBio: users.bio,
      timezone: stations.timezone,
    })
    .from(shows)
    .innerJoin(stations, eq(shows.stationId, stations.id))
    .leftJoin(users, eq(shows.userId, users.id))
    .where(eq(shows.stationId, stationId))
    .orderBy(asc(shows.dayOfWeek), asc(shows.startMinute));
  // The open-shift columns live outside the drizzle table definition (schema.ts
  // is shared); one extra query keyed by show id keeps the join above intact.
  const open = await db().execute<{ id: string; openToCrew: boolean; claimedAt: string | Date | null }>(
    sql`SELECT id, open_to_crew AS "openToCrew", claimed_at AS "claimedAt" FROM shows WHERE station_id = ${stationId}`
  );
  const byId = new Map(open.rows.map((r) => [r.id, r]));
  return rows.map((r) => {
    const extra = byId.get(r.show.id);
    return {
      ...r.show,
      djName: r.djName || null,
      djBio: r.djBio || null,
      timezone: r.timezone,
      openToCrew: extra?.openToCrew === true,
      claimedAt: extra?.claimedAt ? new Date(extra.claimedAt) : null,
    };
  });
}

/** One open shift as the crew board shows it: the weekly slot plus when it next airs. */
export type OpenShift = ShowWithDj & { startsIn: string; daysAhead: number };

/**
 * Slots on the open shift board, soonest first. Only slots the owner marked
 * open AND that still have no presenter are listed, so a claim removes the slot
 * from the board the moment it succeeds.
 */
export async function openShifts(stationId: string, now = new Date()): Promise<OpenShift[]> {
  const list = (await stationShows(stationId)).filter((s) => isOpenShift(s));
  return upcomingShows(list, now, list.length).map(({ show, daysAhead }) => ({
    ...show,
    daysAhead,
    startsIn: startsInLabel(daysAhead),
  }));
}

const DAY_ICS = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];

/**
 * iCal feed of the weekly schedule (F6). Each show is a recurring weekly
 * event; DTSTART uses the most recent past occurrence so calendar apps show
 * it immediately.
 */
export function scheduleICal(stationName: string, list: ShowWithDj[], now = new Date()): string {
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    `PRODID:-//LetsStreamIt//${stationName.replace(/\r?\n/g, " ")}//EN`,
    "CALSCALE:GREGORIAN",
  ];
  for (const s of list) {
    // Most recent occurrence of this weekday+time (may be earlier today).
    const timezone = s.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
    const clock = scheduleClock(now, timezone);
    const date = new Date(Date.UTC(clock.year, clock.month - 1, clock.day));
    date.setUTCDate(date.getUTCDate() - ((clock.dow - s.dayOfWeek + 7) % 7));
    if (clock.dow === s.dayOfWeek && s.startMinute > clock.minute) date.setUTCDate(date.getUTCDate() - 7);
    const wallTime = (minute: number) => {
      const day = new Date(date);
      day.setUTCDate(day.getUTCDate() + Math.floor(minute / 1440));
      const datePart = day.toISOString().slice(0, 10).replace(/-/g, "");
      return `${datePart}T${String(Math.floor((minute % 1440) / 60)).padStart(2, "0")}${String(minute % 60).padStart(2, "0")}00`;
    };
    const escape = (text: string) => text.replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;");
    const desc = escape(s.description || "");
    lines.push(
      "BEGIN:VEVENT",
      `UID:${s.id}@letsstreamit`,
      `DTSTAMP:${stamp}`,
      `DTSTART;TZID=${timezone}:${wallTime(s.startMinute)}`,
      `DTEND;TZID=${timezone}:${wallTime(s.endMinute)}`,
      `RRULE:FREQ=WEEKLY;BYDAY=${DAY_ICS[s.dayOfWeek]}`,
      `SUMMARY:${escape(s.djName ? `${s.title} (${s.djName})` : s.title)}`,
      desc ? `DESCRIPTION:${desc}` : "",
      "END:VEVENT"
    );
  }
  lines.push("END:VCALENDAR");
  return lines.filter(Boolean).join("\r\n");
}
