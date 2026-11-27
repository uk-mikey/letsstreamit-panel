/**
 * Show notes from the tracklist.
 *
 * Every recorded show already has two things nobody writes down: what played and
 * in what order. That is enough to produce the notes an episode page needs — a
 * timestamped set list, the artists heard and what got played twice — without a
 * language model, a key or a bill. `recordings.summary` is where the result goes,
 * which is the same field the public episode page and the podcast feed read.
 *
 * Deterministic on purpose: running it twice on the same show produces the same
 * text, so an operator can tell a regenerate from a change.
 */
import { and, asc, eq, gte, lte } from "drizzle-orm";
import { db } from "./db";
import { recordings, trackHistory } from "./schema";
import type { RecordingRow } from "./recordings";

export type NoteTrack = { artist: string; title: string; offsetSecs: number };

export const SHOW_NOTES_LIMIT = 120;

function stamp(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`
    : `${m}:${String(sec).padStart(2, "0")}`;
}

/**
 * Build the notes. `tracks` is expected in play order with an offset from the
 * start of the recording; anything after `SHOW_NOTES_LIMIT` is summarised rather
 * than listed, because a six-hour show should not become a six-hour page.
 */
export function buildShowNotes(input: {
  title: string;
  airedAt: Date;
  durationSecs: number | null;
  tracks: NoteTrack[];
}): string {
  const tracks = input.tracks.slice(0, SHOW_NOTES_LIMIT);
  const performed = input.tracks.length;
  const lines: string[] = [`${input.title} — ${input.airedAt.toISOString().slice(0, 10)}`];
  if (input.durationSecs) lines.push(`Running time ${stamp(input.durationSecs)}.`);
  if (performed === 0) {
    lines.push("No track history was recorded for this show.");
    return lines.join("\n");
  }

  const artists = new Map<string, number>();
  const plays = new Map<string, number>();
  for (const track of input.tracks) {
    if (track.artist) artists.set(track.artist, (artists.get(track.artist) ?? 0) + 1);
    const label = `${track.artist ? `${track.artist} — ` : ""}${track.title}`;
    plays.set(label, (plays.get(label) ?? 0) + 1);
  }
  const topArtist = [...artists.entries()].sort((a, b) => b[1] - a[1])[0];
  const repeats = [...plays.entries()].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]).slice(0, 3);

  lines.push(
    `${performed} track${performed === 1 ? "" : "s"}, ${artists.size} artist${artists.size === 1 ? "" : "s"}${topArtist ? `, most-featured: ${topArtist[0]} (${topArtist[1]})` : ""}.`
  );
  lines.push("", "SET LIST");
  for (const track of tracks) {
    lines.push(`${stamp(track.offsetSecs)}  ${track.artist ? `${track.artist} — ` : ""}${track.title}`);
  }
  if (input.tracks.length > tracks.length) {
    lines.push(`…and ${input.tracks.length - tracks.length} more.`);
  }
  if (repeats.length > 0) {
    lines.push("", "PLAYED MORE THAN ONCE");
    for (const [label, count] of repeats) lines.push(`${label} ×${count}`);
  }
  return lines.join("\n");
}

export type ShowNotesResult = { ok: true; summary: string; tracks: number } | { ok: false; error: string };

/**
 * Generate and save notes for one recording. The window is the recording's own
 * duration ending at the moment it was registered — recordings are registered
 * when the engine finishes writing them, so that is the closest thing to "the
 * show that just aired" without trusting a filename.
 */
export async function writeShowNotes(rec: RecordingRow): Promise<ShowNotesResult> {
  const end = rec.createdAt;
  const durationSecs = rec.durationSecs ?? 60 * 60;
  const start = new Date(end.getTime() - durationSecs * 1000);
  const rows = await db()
    .select()
    .from(trackHistory)
    .where(
      and(
        eq(trackHistory.stationId, rec.stationId),
        gte(trackHistory.startedAt, start),
        lte(trackHistory.startedAt, end)
      )
    )
    .orderBy(asc(trackHistory.startedAt));

  if (rows.length === 0) {
    return { ok: false, error: "No track history was recorded for that window, so there is nothing to write from." };
  }
  const notes = buildShowNotes({
    title: rec.title,
    airedAt: end,
    durationSecs: rec.durationSecs,
    tracks: rows.map((row) => ({
      artist: row.artist ?? "",
      title: row.title,
      offsetSecs: (row.startedAt.getTime() - start.getTime()) / 1000,
    })),
  });
  await db().update(recordings).set({ summary: notes }).where(eq(recordings.id, rec.id));
  return { ok: true, summary: notes, tracks: rows.length };
}
