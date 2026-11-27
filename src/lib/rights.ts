/**
 * Rights reporting — the play log with the identifiers a collecting society asks
 * for.
 *
 * `reports.ts` already answers "what aired, how often". This adds the two things
 * a royalty or publisher filing needs: the ISRC of each recording where the file
 * carried one, and a period that is a calendar month rather than "the last 30
 * days". A track with no ISRC is not dropped — it prints a blank cell, because an
 * unmatched title is a question the operator can answer and a missing row is not.
 */
import { eq } from "drizzle-orm";
import { db } from "./db";
import { mediaFiles } from "./schema";
import { isoDay, playLog, toCsv, type Range } from "./reports";

export type RightsRow = {
  artist: string;
  title: string;
  isrc: string;
  plays: number;
  firstPlayed: Date;
  lastPlayed: Date;
};

function key(artist: string | null, title: string): string {
  return `${(artist ?? "").trim().toLowerCase()}|${title.trim().toLowerCase()}`;
}

/** The play log joined to each file's ISRC tag, by artist+title then title alone. */
export async function rightsReport(stationId: string, range: Range): Promise<RightsRow[]> {
  const [plays, files] = await Promise.all([
    playLog(stationId, range),
    db()
      .select({ title: mediaFiles.title, artist: mediaFiles.artist, isrc: mediaFiles.isrc })
      .from(mediaFiles)
      .where(eq(mediaFiles.stationId, stationId)),
  ]);

  const byExact = new Map<string, string>();
  const byTitle = new Map<string, string>();
  for (const file of files) {
    if (!file.isrc || !file.title) continue;
    byExact.set(key(file.artist, file.title), file.isrc);
    if (!byTitle.has(file.title.trim().toLowerCase())) byTitle.set(file.title.trim().toLowerCase(), file.isrc);
  }

  return plays.map((row) => ({
    artist: row.artist ?? "",
    title: row.title,
    isrc: byExact.get(key(row.artist, row.title)) ?? byTitle.get(row.title.trim().toLowerCase()) ?? "",
    plays: row.plays,
    firstPlayed: new Date(row.firstPlayed),
    lastPlayed: new Date(row.lastPlayed),
  }));
}

/** A calendar month containing `date` (UTC), as the filing period. */
export function monthRange(date = new Date()): Range {
  const from = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
  const to = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0, 23, 59, 59, 999));
  return { from, to };
}

export function rightsFileName(station: { slug: string | null; name: string }, range: Range): string {
  const slug = (station.slug || station.name || "station").replace(/[^a-z0-9-]+/gi, "-").replace(/^-|-$/g, "").toLowerCase();
  return `${slug}-rights-${isoDay(range.from).slice(0, 7)}.csv`;
}

/**
 * The CSV: one row per title with its plays and the period's bounds, which is
 * the shape both a spreadsheet and a society's template can take.
 */
export function rightsCsv(
  station: { name: string; slug: string | null },
  range: Range,
  rows: RightsRow[]
): string {
  return toCsv(
    ["Station", "Period start", "Period end", "Artist", "Title", "ISRC", "Plays", "First played", "Last played"],
    rows.map((r) => [
      station.name,
      isoDay(range.from),
      isoDay(range.to),
      r.artist,
      r.title,
      r.isrc,
      r.plays,
      new Date(r.firstPlayed).toISOString(),
      new Date(r.lastPlayed).toISOString(),
    ])
  );
}

/** Short human summary for the monthly email (top rows, not the whole file). */
export function rightsSummary(rows: RightsRow[], limit = 10): string {
  if (rows.length === 0) return "No plays were logged in this period.";
  const listed = rows.slice(0, limit);
  const lines = listed.map(
    (r, i) => `${i + 1}. ${r.artist ? `${r.artist} — ` : ""}${r.title} · ${r.plays} plays${r.isrc ? ` · ${r.isrc}` : " · (no ISRC)"}`
  );
  const missing = rows.filter((r) => !r.isrc).length;
  return [
    `${rows.length} distinct titles aired, ${rows.reduce((s, r) => s + r.plays, 0)} plays total.`,
    "",
    ...lines,
    ...(rows.length > listed.length ? ["", `…and ${rows.length - listed.length} more in the CSV.`] : []),
    ...(missing > 0 ? ["", `${missing} of them have no ISRC on file — adding the tag to the source file makes the filing complete.`] : []),
  ].join("\n");
}
