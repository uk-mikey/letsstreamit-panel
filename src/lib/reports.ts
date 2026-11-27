import { and, eq, gte, lte, sql } from "drizzle-orm";
import { db } from "./db";
import { mediaFiles, spotPlays, spots, trackHistory } from "./schema";

/**
 * Reporting (features 11 & 15) — the play log (what aired, how often, for
 * royalty/publisher reporting) and sponsor plays (what an advertiser actually
 * got), both exportable as CSV straight from the dashboard.
 */

export type Range = { from: Date; to: Date };

export function defaultRange(days = 30): Range {
  const to = new Date();
  const from = new Date(Date.now() - days * 86_400_000);
  return { from, to };
}

export type PlayLogRow = {
  artist: string | null;
  title: string;
  plays: number;
  firstPlayed: Date;
  lastPlayed: Date;
};

/** Aggregated play log over a period (artist/title + counts). */
export async function playLog(stationId: string, range: Range): Promise<PlayLogRow[]> {
  const rows = await db()
    .select({
      artist: trackHistory.artist,
      title: trackHistory.title,
      plays: sql<number>`count(*)::int`,
      firstPlayed: sql<Date>`min(${trackHistory.startedAt})`,
      lastPlayed: sql<Date>`max(${trackHistory.startedAt})`,
    })
    .from(trackHistory)
    .where(
      and(
        eq(trackHistory.stationId, stationId),
        gte(trackHistory.startedAt, range.from),
        lte(trackHistory.startedAt, range.to)
      )
    )
    .groupBy(trackHistory.artist, trackHistory.title)
    .orderBy(sql`count(*) desc`)
    .limit(1000);
  return rows as PlayLogRow[];
}

export type SponsorRow = {
  sponsor: string;
  kind: string;
  plays: number;
  configuredInterval: number;
  lastPlayed: Date | null;
};

/** Sponsor/jingle plays per spot over a period. */
export async function sponsorReport(stationId: string, range: Range): Promise<SponsorRow[]> {
  const rows = await db()
    .select({
      sponsor: sql<string>`coalesce(${mediaFiles.title}, ${mediaFiles.path})`,
      kind: spots.kind,
      plays: sql<number>`count(${spotPlays.id})::int`,
      configuredInterval: spots.intervalMinutes,
      lastPlayed: sql<Date | null>`max(${spotPlays.ts})`,
    })
    .from(spots)
    .innerJoin(mediaFiles, eq(spots.mediaId, mediaFiles.id))
    .leftJoin(
      spotPlays,
      and(
        eq(spotPlays.spotId, spots.id),
        gte(spotPlays.ts, range.from),
        lte(spotPlays.ts, range.to)
      )
    )
    .where(eq(spots.stationId, stationId))
    .groupBy(sql`coalesce(${mediaFiles.title}, ${mediaFiles.path})`, spots.kind, spots.intervalMinutes)
    .orderBy(sql`count(${spotPlays.id}) desc`);
  return rows as SponsorRow[];
}

/**
 * Neutralise a cell a spreadsheet would run as a formula.
 *
 * Titles and artist names come from uploaded files, so a track tagged
 * `=HYPERLINK("http://evil","open")` would otherwise execute when the operator
 * opens the exported reports CSV. A leading apostrophe is the standard defence:
 * Excel and Sheets show the text and treat the cell as literal. Only strings are
 * touched — a number like -12 must stay a number.
 */
export function csvSafe(value: string): string {
  return /^\s*[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

/** RFC 4180-style CSV with a header row. */
export function toCsv(header: string[], rows: (string | number | null | undefined)[][]): string {
  const cell = (value: string | number | null | undefined) => {
    if (value === null || value === undefined) return "";
    const s = typeof value === "number" ? String(value) : csvSafe(value);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [header, ...rows].map((row) => row.map(cell).join(",")).join("\r\n") + "\r\n";
}

export function isoDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** Parse ?from=/&to= (YYYY-MM-DD) with a sensible default window. */
export function parseRange(from?: string | null, to?: string | null, fallbackDays = 30): Range {
  const toDate = to ? new Date(`${to}T23:59:59.999Z`) : new Date();
  const fromDate = from
    ? new Date(`${from}T00:00:00.000Z`)
    : new Date(toDate.getTime() - fallbackDays * 86_400_000);
  if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime())) return defaultRange(fallbackDays);
  return { from: fromDate, to: toDate };
}
