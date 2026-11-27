/**
 * Tune-out analytics — where listeners actually leave.
 *
 * Listener counts answer "how many"; they cannot answer "when". The player knows
 * both, so it reports one row per listening session that ended
 * (src/components/radio-player.tsx → POST /api/stations/<id>/tune-out) carrying
 * how long audio actually played, what was on air at the end, and how far into
 * that track the listener was. This module turns those rows into the two numbers
 * a programmer can act on:
 *
 *   - the session-length curve (how many people made it past a minute), and
 *   - per-track early exits — "this track loses a third of the audience in its
 *     intro" is a decision, where "1,204 listeners" is not.
 *
 * Nothing here is a listener identity: `sessionKey` is a random value the
 * browser makes for its own session, and there is no IP or account on the row.
 */
import { and, eq, gte, sql } from "drizzle-orm";
import { db } from "./db";
import { listenerSessions } from "./schema";

/** A listener who leaves before this many seconds of the track counts as an early exit. */
export const EARLY_EXIT_SECS = 60;

export const TUNE_OUT_REASONS = ["closed", "paused", "hidden", "stop"] as const;
export type TuneOutReason = (typeof TUNE_OUT_REASONS)[number];

export type TuneOutPayload = {
  sessionKey: string;
  seconds: number;
  trackTitle: string;
  trackArtist: string;
  trackOffsetSecs: number;
  reason: TuneOutReason;
  startedAt: Date | null;
};

const MAX_SECONDS = 24 * 60 * 60;
const MAX_TEXT = 200;

function text(value: unknown, max = MAX_TEXT): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

/**
 * Validate one report. Rejects rather than repairs anything a real player cannot
 * produce — a session key that is not the browser's own random id, a length
 * beyond a day, an unknown reason — because this route is public and the table
 * is what the station's programming decisions are read from.
 */
export function parseTuneOut(input: unknown): { value?: TuneOutPayload; error?: string } {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { error: "Expected a JSON object." };
  }
  const body = input as Record<string, unknown>;
  const sessionKey = text(body.sessionKey, 64);
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(sessionKey)) {
    return { error: "sessionKey must be 8–64 letters, digits, - or _." };
  }
  const seconds = Math.round(Number(body.seconds));
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > MAX_SECONDS) {
    return { error: `seconds must be between 0 and ${MAX_SECONDS}.` };
  }
  const offset = Math.round(Number(body.trackOffsetSecs));
  if (!Number.isFinite(offset) || offset < 0 || offset > MAX_SECONDS) {
    return { error: "trackOffsetSecs is out of range." };
  }
  const reason = typeof body.reason === "string" && (TUNE_OUT_REASONS as readonly string[]).includes(body.reason)
    ? (body.reason as TuneOutReason)
    : "closed";
  let startedAt: Date | null = null;
  if (typeof body.startedAt === "string" && body.startedAt) {
    const parsed = new Date(body.startedAt);
    startedAt = Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  return {
    value: {
      sessionKey,
      seconds,
      trackTitle: text(body.trackTitle),
      trackArtist: text(body.trackArtist),
      trackOffsetSecs: Math.min(offset, seconds + offset),
      reason,
      // A start time the browser reports is only trusted when it is plausible:
      // within the last day and not after the session could have ended.
      startedAt:
        startedAt && Date.now() - startedAt.getTime() < MAX_SECONDS * 1000 && startedAt.getTime() <= Date.now()
          ? startedAt
          : null,
    },
  };
}

/** Store one ended session. A retried beacon is ignored, not counted twice. */
export async function recordTuneOut(stationId: string, payload: TuneOutPayload): Promise<void> {
  await db()
    .insert(listenerSessions)
    .values({
      stationId,
      sessionKey: payload.sessionKey,
      seconds: payload.seconds,
      trackTitle: payload.trackTitle,
      trackArtist: payload.trackArtist,
      trackOffsetSecs: payload.trackOffsetSecs,
      reason: payload.reason,
      ...(payload.startedAt ? { startedAt: payload.startedAt } : {}),
    })
    .onConflictDoNothing();
}

export type SessionBucket = { label: string; sessions: number; share: number };

export type TrackLeak = {
  track: string;
  artist: string;
  sessions: number;
  early: number;
  earlyShare: number;
  averageSeconds: number;
};

export type TuneOutReport = {
  /** Ended sessions in the window. */
  sessions: number;
  averageSeconds: number;
  /** How long ended sessions lasted, as a distribution that sums to 100%. */
  buckets: SessionBucket[];
  /** Overall share of sessions that ended inside the first minute of the track. */
  earlyShare: number;
  /** Tracks that lose listeners soonest, worst first. */
  leakers: TrackLeak[];
  /** Most-listened tracks in the window, for contrast with the leakers. */
  keepers: TrackLeak[];
};

const BUCKET_LABELS = ["under a minute", "1–5 minutes", "5–15 minutes", "15–30 minutes", "30 minutes or more"];

/**
 * Turn the cumulative counts into a distribution. Pure, so the arithmetic that
 * the whole card is read from can be checked without a database.
 */
export function sessionBuckets(input: {
  sessions: number;
  under1: number;
  under5: number;
  under15: number;
  under30: number;
}): SessionBucket[] {
  const counts = [
    input.under1,
    input.under5 - input.under1,
    input.under15 - input.under5,
    input.under30 - input.under15,
    input.sessions - input.under30,
  ];
  const share = (n: number) => (input.sessions > 0 ? Math.round((n / input.sessions) * 100) : 0);
  return counts.map((count, i) => ({
    label: BUCKET_LABELS[i],
    sessions: Math.max(0, count),
    share: share(Math.max(0, count)),
  }));
}

/**
 * Session curve + per-track early exits for the last `days`, newest first by
 * severity. Aggregated in SQL: a busy station accumulates tens of thousands of
 * rows a month and the analytics tab must not pull them into memory.
 */
export async function tuneOutReport(stationId: string, days = 30): Promise<TuneOutReport> {
  const since = new Date(Date.now() - Math.max(1, days) * 86_400_000);
  const window = and(eq(listenerSessions.stationId, stationId), gte(listenerSessions.endedAt, since));

  const totals = await db()
    .select({
      sessions: sql<number>`count(*)::int`,
      averageSeconds: sql<number>`coalesce(round(avg(${listenerSessions.seconds}))::int, 0)`,
      early: sql<number>`count(*) filter (where ${listenerSessions.trackOffsetSecs} < ${EARLY_EXIT_SECS})::int`,
      under1: sql<number>`count(*) filter (where ${listenerSessions.seconds} < 60)::int`,
      under5: sql<number>`count(*) filter (where ${listenerSessions.seconds} < 300)::int`,
      under15: sql<number>`count(*) filter (where ${listenerSessions.seconds} < 900)::int`,
      under30: sql<number>`count(*) filter (where ${listenerSessions.seconds} < 1800)::int`,
    })
    .from(listenerSessions)
    .where(window);

  const row = totals[0] ?? { sessions: 0, averageSeconds: 0, early: 0, under1: 0, under5: 0, under15: 0, under30: 0 };
  const share = (n: number) => (row.sessions > 0 ? Math.round((n / row.sessions) * 100) : 0);
  // A distribution, not a cumulative curve: each session lands in exactly one
  // bucket, so the shares add up to 100 and "1–5 minutes" means what it says.
  const buckets = sessionBuckets(row);

  const grouped = await db()
    .select({
      track: listenerSessions.trackTitle,
      artist: listenerSessions.trackArtist,
      sessions: sql<number>`count(*)::int`,
      early: sql<number>`count(*) filter (where ${listenerSessions.trackOffsetSecs} < ${EARLY_EXIT_SECS})::int`,
      averageSeconds: sql<number>`coalesce(round(avg(${listenerSessions.seconds}))::int, 0)`,
    })
    .from(listenerSessions)
    .where(and(window, sql`${listenerSessions.trackTitle} <> ''`))
    .groupBy(listenerSessions.trackTitle, listenerSessions.trackArtist)
    .having(sql`count(*) >= 3`);

  const asLeak = (g: (typeof grouped)[number]): TrackLeak => ({
    track: g.track,
    artist: g.artist,
    sessions: g.sessions,
    early: g.early,
    earlyShare: g.sessions > 0 ? Math.round((g.early / g.sessions) * 100) : 0,
    averageSeconds: g.averageSeconds,
  });

  // Ranked by early-exit share, not raw count: a hit played 200 times will
  // always have more quitters than a B-side played six times, and the point of
  // this table is which track loses *its* audience.
  const ranked = grouped.map(asLeak);
  const leakers = [...ranked].sort((a, b) => b.earlyShare - a.earlyShare || b.early - a.early).slice(0, 10);
  const keepers = [...ranked].sort((a, b) => a.earlyShare - b.earlyShare || b.sessions - a.sessions).slice(0, 5);

  return {
    sessions: row.sessions,
    averageSeconds: row.averageSeconds,
    buckets,
    earlyShare: share(row.early),
    leakers,
    keepers,
  };
}

/**
 * Drop sessions older than `days`. Called from the scheduler's hourly upkeep so
 * the table stays a recent-behaviour record rather than an ever-growing log — the
 * analytics card only reads 30 days anyway.
 */
export async function pruneTuneOut(days = 180): Promise<number> {
  const cutoff = new Date(Date.now() - Math.max(30, days) * 86_400_000);
  const result = await db()
    .delete(listenerSessions)
    .where(sql`${listenerSessions.endedAt} < ${cutoff}`)
    .returning({ id: listenerSessions.id });
  return result.length;
}

/** Plain-language sentence for the share of listeners who leave in the intro. */
export function earlyExitSentence(report: TuneOutReport): string {
  if (report.sessions === 0) return "No ended sessions recorded yet — the number appears once listeners have tuned in and stopped.";
  if (report.earlyShare === 0) return "Nobody left inside the first minute of a track in this window.";
  return `${report.earlyShare}% of sessions ended within the first minute of the track that was playing.`;
}
