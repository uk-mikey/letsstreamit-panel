import { asc, eq } from "drizzle-orm";
import { db } from "./db";
import { shows, users, stations } from "./schema";
import { scheduleClock } from "./schedule-shared";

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

export type ShowWithDj = ShowRow & { djName: string | null; djBio: string | null; timezone?: string };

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
  return rows.map((r) => ({ ...r.show, djName: r.djName || null, djBio: r.djBio || null, timezone: r.timezone }));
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
