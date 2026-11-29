/**
 * Archive hour — a schedule slot that plays a recording instead of the live AutoDJ.
 *
 * Stations already keep an episode archive (`recordings`, with the show it came
 * from), and they already schedule shows. What was missing was the join: a slot
 * whose presenter is nobody, because the episode being aired is last week's.
 * The rotation engine calls this once per tick; when the show on the air right
 * now has a finished recording, that episode is put at the head of the queue.
 *
 * "Once per occurrence" is the important part. The queue window is rebuilt from
 * the rotation every tick, so without a guard the episode would be re-inserted
 * the moment it finished draining, looping the same hour until the slot ended.
 * The occurrence key is the show's start on the current day, kept in memory; a
 * process restart during the slot may replay the episode from its start, which
 * is a better failure than silence and is stated here rather than hidden.
 */
import fs from "node:fs";
import { and, desc, eq } from "drizzle-orm";
import { db } from "./db";
import { recordings, shows } from "./schema";

/** `${stationId}:${showId}` → the occurrence (`YYYY-MM-DD:startMinute`) already injected. */
const played = new Map<string, string>();

function minuteNow(now = new Date()): number {
  return now.getHours() * 60 + now.getMinutes();
}

/** `shows.day_of_week` is 0 = Monday, while `Date#getDay` is 0 = Sunday. */
function isoDay(now = new Date()): number {
  return (now.getDay() + 6) % 7;
}

function occurrenceKey(now: Date, startMinute: number): string {
  const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  return `${date}:${startMinute}`;
}

export type ArchiveSlot = { showId: string; showTitle: string; filePath: string; occurrence: string };

/**
 * The recording that should be at the head of the queue for this station right
 * now, or null. A slot is "on" when the station's local weekday and minute fall
 * inside one of its shows; the newest ready recording for that show is the
 * episode. The file must still exist — an archive that was pruned is a slot with
 * nothing to air, not an engine failure.
 */
export async function archiveForNow(stationId: string, now = new Date()): Promise<ArchiveSlot | null> {
  const minute = minuteNow(now);
  const day = isoDay(now);
  const slots = await db()
    .select()
    .from(shows)
    .where(and(eq(shows.stationId, stationId), eq(shows.dayOfWeek, day)));
  const active = slots.filter((slot) => {
    if (slot.startMinute === slot.endMinute) return false;
    if (slot.startMinute < slot.endMinute) return minute >= slot.startMinute && minute < slot.endMinute;
    // A slot that wraps past midnight.
    return minute >= slot.startMinute || minute < slot.endMinute;
  });
  if (active.length === 0) return null;

  for (const slot of active) {
    const occurrence = occurrenceKey(now, slot.startMinute);
    const key = `${stationId}:${slot.id}`;
    if (played.get(key) === occurrence) continue;
    const [episode] = await db()
      .select()
      .from(recordings)
      .where(
        and(
          eq(recordings.stationId, stationId),
          eq(recordings.showId, slot.id),
          eq(recordings.status, "ready")
        )
      )
      .orderBy(desc(recordings.createdAt))
      .limit(1);
    if (!episode || !episode.filePath || !fs.existsSync(episode.filePath)) continue;
    played.set(key, occurrence);
    return { showId: slot.id, showTitle: slot.title, filePath: episode.filePath, occurrence };
  }
  return null;
}

/** Test seam / manual override: forget what has aired so the next tick replays. */
export function resetArchiveHour(stationId?: string): void {
  if (!stationId) {
    played.clear();
    return;
  }
  for (const key of played.keys()) if (key.startsWith(`${stationId}:`)) played.delete(key);
}
