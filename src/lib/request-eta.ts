/**
 * How long until an approved request plays.
 *
 * The rotation engine places approved requests at the head of
 * `<station>/rotation.m3u` and marks them played as they air (src/lib/rotation.ts),
 * so "where am I in the queue" is answerable without a new column: the approved
 * requests that are not yet played are the queue, in the order they were
 * approved. What the panel cannot know is exactly what will play between them —
 * the queue window is rebuilt as it is consumed — so the wait is an estimate
 * built from the station's own average track length, and the UI says "about".
 *
 * Every number here comes from rows the station already has (`song_requests`
 * and `media_files.duration`); nothing is written and nothing is inferred about
 * a listener.
 */
import { and, asc, eq, inArray } from "drizzle-orm";
import { db } from "./db";
import { mediaFiles, songRequests } from "./schema";

/** Used when a station has no media with a known duration (a fresh install). */
const FALLBACK_TRACK_SECONDS = 210;
/** A queue longer than this is not a queue anyone is waiting on. */
const MAX_QUEUE = 50;

export type RequestQueueEntry = {
  id: string;
  track: string;
  /** 1 = plays first among the approved requests. */
  position: number;
  /** Estimated minutes until this request airs. */
  etaMinutes: number;
};

export type RequestQueue = {
  entries: RequestQueueEntry[];
  /** Approved requests still waiting. */
  waiting: number;
  /** Estimated minutes until the last one airs. */
  etaMinutes: number | null;
  /** Average track length the estimate was built from. */
  averageTrackSeconds: number;
};

const EMPTY: RequestQueue = { entries: [], waiting: 0, etaMinutes: null, averageTrackSeconds: FALLBACK_TRACK_SECONDS };

/** The approved, not-yet-played requests, first to last, with an ETA each. */
export async function requestQueue(stationId: string): Promise<RequestQueue> {
  const waiting = await db()
    .select({ id: songRequests.id, track: songRequests.track })
    .from(songRequests)
    .where(and(eq(songRequests.stationId, stationId), inArray(songRequests.status, ["approved"])))
    .orderBy(asc(songRequests.createdAt))
    .limit(MAX_QUEUE);
  if (waiting.length === 0) return EMPTY;

  const durations = await db()
    .select({ duration: mediaFiles.duration })
    .from(mediaFiles)
    .where(eq(mediaFiles.stationId, stationId));
  const known = durations
    .map((row) => row.duration)
    .filter((value): value is number => typeof value === "number" && value > 0);
  const averageTrackSeconds = known.length
    ? Math.max(30, Math.round(known.reduce((sum, value) => sum + value, 0) / known.length))
    : FALLBACK_TRACK_SECONDS;

  const entries: RequestQueueEntry[] = waiting.map((row, index) => ({
    id: row.id,
    track: row.track,
    position: index + 1,
    // At least a minute: "0 minutes" reads as "playing now", which an approved
    // request is not — the current track still has to finish.
    etaMinutes: Math.max(1, Math.round(((index + 1) * averageTrackSeconds) / 60)),
  }));

  return {
    entries,
    waiting: entries.length,
    etaMinutes: entries[entries.length - 1]?.etaMinutes ?? null,
    averageTrackSeconds,
  };
}

/** A one-line summary for the public request form: "3 ahead, about 11 min". */
export function requestQueueSummary(queue: RequestQueue): string {
  if (queue.waiting === 0) return "Nothing is waiting — yours would be next.";
  const requests = `${queue.waiting} request${queue.waiting === 1 ? "" : "s"} ahead`;
  return queue.etaMinutes ? `${requests}, about ${queue.etaMinutes} min` : requests;
}
