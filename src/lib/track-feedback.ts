/**
 * Rotation feedback: listeners like, skip or dislike the track that is on air
 * (src/app/api/stations/[id]/feedback/route.ts), and the AutoDJ rotation uses
 * that opinion to order what plays next (src/lib/rotation.ts).
 *
 * The rules, kept pure at the top so they can be reasoned about — and checked —
 * without a database:
 *
 *   * A vote counts for a track, not for "whatever is playing": the key is the
 *     same normalised `<artist>|<title>` the charts use (src/lib/hype.ts), so
 *     "Artist - Title", "artist — title" and a title with no artist still
 *     collapse to one score.
 *   * like +1, skip −0.5, dislike −1. The total becomes a weight around 1.0:
 *     a track with positive feedback moves earlier in the planned rotation
 *     window, one with negative feedback moves later (and past the window,
 *     which is cut at twenty tracks, so it is planned less often).
 *   * Votes older than 30 days stop counting, so a track that was disliked a
 *     season ago gets a fresh start.
 *   * A listener has one vote per track. Voting again — with the same choice
 *     or a different one — updates the row rather than adding another, and a
 *     listener is stored only as a salted hash. Nothing here is meant to be a
 *     poll: it is a steering signal, and one listener is one listener.
 *   * No feedback means weight 1 for every track, and the rotation's output is
 *     exactly what it was before this feature existed.
 */
import { and, eq, gte, or, sql } from "drizzle-orm";
import { index, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { db } from "./db";
import { mediaFiles } from "./schema";
import { normalizeTrackKey } from "./hype";
import { splitTitle } from "./history";

/** The three answers a listener can give about the track on air. */
export const FEEDBACK_VOTES = ["like", "skip", "dislike"] as const;
export type FeedbackVote = (typeof FEEDBACK_VOTES)[number];

/** How much one vote moves a track's score. */
export const FEEDBACK_SCORE: Record<FeedbackVote, number> = {
  like: 1,
  skip: -0.5,
  dislike: -1,
};

/** Votes older than this (since they were last changed) stop counting. */
export const FEEDBACK_WINDOW_DAYS = 30;

/** Rotation weight bounds and step: weight = 1 + score × step, clamped. */
export const FEEDBACK_WEIGHT_MIN = 0.3;
export const FEEDBACK_WEIGHT_MAX = 1.8;
export const FEEDBACK_WEIGHT_STEP = 0.15;

export function isFeedbackVote(value: unknown): value is FeedbackVote {
  return typeof value === "string" && (FEEDBACK_VOTES as readonly string[]).includes(value);
}

/** Sum the score of a list of votes; unknown values are ignored. */
export function feedbackScore(votes: readonly string[]): number {
  let total = 0;
  for (const vote of votes) {
    if (isFeedbackVote(vote)) total += FEEDBACK_SCORE[vote];
  }
  return total;
}

/** Turn a score into a rotation weight multiplier around 1.0. */
export function feedbackWeight(score: number): number {
  if (!Number.isFinite(score) || score === 0) return 1;
  const raw = 1 + score * FEEDBACK_WEIGHT_STEP;
  const clamped = Math.min(FEEDBACK_WEIGHT_MAX, Math.max(FEEDBACK_WEIGHT_MIN, raw));
  return Math.round(clamped * 1000) / 1000;
}

/**
 * Stable order by weight, heaviest first. Ties — and the no-feedback case
 * where every weight is 1 — keep the rotation's own order, and when nothing
 * carries feedback the input is returned in the same order it came in.
 */
export function feedbackSort<T>(items: readonly T[], weightOf: (item: T) => number): T[] {
  const weighted = items.map((item, i) => ({ item, i, w: weightOf(item) }));
  if (weighted.every((entry) => entry.w === 1)) return [...items];
  weighted.sort((a, b) => b.w - a.w || a.i - b.i);
  return weighted.map((entry) => entry.item);
}

/**
 * The feedback key of a track, from a raw title and optional artist tag.
 *
 * Streaming metadata comes in two shapes: the engine's "Artist - Title" line
 * and a media file's own tags, where the title may hold either just the title
 * or the whole line. Both must produce the same key as the charts do.
 */
export function trackKeyFor(title: string | null | undefined, artist?: string | null): string {
  const raw = (title ?? "").trim();
  const tagArtist = (artist ?? "").trim();
  if (!raw && !tagArtist) return "";
  const split = splitTitle(raw);
  const name = split.artist ? split.title : raw;
  const by = tagArtist || split.artist || "";
  return normalizeTrackKey(name, by);
}

/** The feedback key of a library row. */
export function mediaTrackKey(row: { title?: string | null; artist?: string | null }): string {
  return trackKeyFor(row.title, row.artist);
}

/** What the now-playing string (plus an optional artist tag) votes about. */
export function feedbackTrackKey(
  rawTitle: string,
  fileArtist?: string | null
): { trackKey: string; title: string; artist: string | null } {
  const raw = (rawTitle ?? "").trim();
  const tagArtist = (fileArtist ?? "").trim();
  const split = splitTitle(raw);
  const title = split.artist ? split.title : raw;
  const artist = tagArtist || split.artist || null;
  return { trackKey: normalizeTrackKey(title, artist ?? ""), title, artist: artist || null };
}

/** One row per listener per track; voting again updates that row. */
export const trackFeedback = pgTable(
  "track_feedback",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    stationId: uuid("station_id").notNull(),
    mediaId: uuid("media_id"),
    trackKey: text("track_key").notNull(),
    vote: text("vote").notNull(),
    voterHash: text("voter_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("track_feedback_vote_idx").on(t.stationId, t.voterHash, t.trackKey),
    index("track_feedback_station_idx").on(t.stationId, t.updatedAt),
  ]
);

export type FeedbackSummary = { like: number; skip: number; dislike: number; weight: number };

/** Insert this listener's vote, or replace the one they gave before. */
export async function recordFeedback(input: {
  stationId: string;
  mediaId: string | null;
  trackKey: string;
  vote: FeedbackVote;
  voterHash: string;
}): Promise<void> {
  const now = new Date();
  await db()
    .insert(trackFeedback)
    .values({
      stationId: input.stationId,
      mediaId: input.mediaId,
      trackKey: input.trackKey,
      vote: input.vote,
      voterHash: input.voterHash,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [trackFeedback.stationId, trackFeedback.voterHash, trackFeedback.trackKey],
      set: { vote: input.vote, mediaId: input.mediaId, updatedAt: now },
    });
}

/**
 * The library row the on-air track corresponds to, if there is one. Only used
 * to attach a reference to the vote; the score is keyed on the track key, so
 * a live DJ's track that is not in the library still votes fine.
 */
export async function findFeedbackMedia(
  stationId: string,
  title: string,
  artist: string | null
): Promise<string | null> {
  const wanted = normalizeTrackKey(title, artist ?? "");
  if (!wanted || wanted === "|") return null;
  const variants = Array.from(
    new Set(
      [title, artist ? `${artist} - ${title}` : "", artist ? `${title} - ${artist}` : ""]
        .map((value) => value.trim().toLowerCase())
        .filter(Boolean)
    )
  );
  if (variants.length === 0) return null;
  const match = or(...variants.map((value) => sql`lower(${mediaFiles.title}) = ${value}`));
  const rows = await db()
    .select({ id: mediaFiles.id, title: mediaFiles.title, artist: mediaFiles.artist })
    .from(mediaFiles)
    .where(and(eq(mediaFiles.stationId, stationId), match))
    .limit(20);
  return rows.find((row) => mediaTrackKey(row) === wanted)?.id ?? null;
}

/** Current standing of one track inside the scoring window. */
export async function feedbackSummary(
  stationId: string,
  trackKey: string,
  now = new Date()
): Promise<FeedbackSummary> {
  const rows = await db()
    .select({ vote: trackFeedback.vote, count: sql<number>`count(*)::int` })
    .from(trackFeedback)
    .where(
      and(
        eq(trackFeedback.stationId, stationId),
        eq(trackFeedback.trackKey, trackKey),
        gte(trackFeedback.updatedAt, windowStart(now))
      )
    )
    .groupBy(trackFeedback.vote);
  const count = (vote: FeedbackVote) => rows.find((row) => row.vote === vote)?.count ?? 0;
  const like = count("like");
  const skip = count("skip");
  const dislike = count("dislike");
  const score =
    FEEDBACK_SCORE.like * like + FEEDBACK_SCORE.skip * skip + FEEDBACK_SCORE.dislike * dislike;
  return { like, skip, dislike, weight: feedbackWeight(score) };
}

/**
 * Rotation weights for every track with feedback in the window, keyed by
 * `trackKey`. Tracks with no feedback are absent — the caller treats a missing
 * key as weight 1.
 */
export async function feedbackWeights(
  stationId: string,
  now = new Date()
): Promise<Map<string, number>> {
  const rows = await db()
    .select({ trackKey: trackFeedback.trackKey, vote: trackFeedback.vote })
    .from(trackFeedback)
    .where(
      and(
        eq(trackFeedback.stationId, stationId),
        gte(trackFeedback.updatedAt, windowStart(now))
      )
    );
  const scores = new Map<string, number>();
  for (const row of rows) {
    if (!isFeedbackVote(row.vote)) continue;
    scores.set(row.trackKey, (scores.get(row.trackKey) ?? 0) + FEEDBACK_SCORE[row.vote]);
  }
  const weights = new Map<string, number>();
  for (const [key, score] of scores) {
    const weight = feedbackWeight(score);
    if (weight !== 1) weights.set(key, weight);
  }
  return weights;
}

function windowStart(now: Date): Date {
  return new Date(now.getTime() - FEEDBACK_WINDOW_DAYS * 86_400_000);
}
