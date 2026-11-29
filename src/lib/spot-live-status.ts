import { eq } from "drizzle-orm";
import { db } from "./db";
import { mediaFiles } from "./schema";
import type { StationRow } from "./types";
import { livePolicyOf, spotPauseNotice, type SpotPause } from "./spot-policy";
import { nextDueSpot } from "./spot-campaigns";
import { playingFile } from "./rotation";
import { stationStatus } from "./streams";

export type SpotLiveStatus = {
  /** The AutoDJ process is alive — which cause the page colours the badge for. */
  autoDjRunning: boolean;
  /** What to show the owner, or null when there is nothing to explain. */
  pause: SpotPause | null;
};

/**
 * Why spots are (or are not) airing right now, for the Rotation tab.
 *
 * Deliberately derived from the same three signals the rotation writer uses —
 * `playingFile()` for "is the AutoDJ audible", `nextDueSpot()` for "is a spot
 * due", `spots.live_policy` for the choice — so the panel cannot drift from the
 * accounting. A held spot writes no proof-of-play row, which would otherwise be
 * invisible until an owner compared billed airings with the show schedule.
 */
export async function spotLiveStatus(st: StationRow, hasSpots: boolean): Promise<SpotLiveStatus> {
  const [status, due] = await Promise.all([stationStatus(st), hasSpots ? nextDueSpot(st.id) : null]);
  const pause = spotPauseNotice({
    hasSpots,
    autoDjRunning: status.autodjRunning,
    autoDjAudible: playingFile(st) !== "",
    due: due
      ? { title: (await titleOf(due.spot.mediaId)) ?? "A due spot", policy: livePolicyOf(due.spot.livePolicy) }
      : null,
  });
  return { autoDjRunning: status.autodjRunning, pause };
}

async function titleOf(mediaId: string): Promise<string | null> {
  const rows = await db()
    .select({ title: mediaFiles.title, path: mediaFiles.path })
    .from(mediaFiles)
    .where(eq(mediaFiles.id, mediaId));
  return rows[0] ? rows[0].title || rows[0].path : null;
}
