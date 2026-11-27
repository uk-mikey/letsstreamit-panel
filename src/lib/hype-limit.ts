import { and, eq, gte, lt, sql } from "drizzle-orm";
import { db } from "./db";
import { hypeEvents } from "./schema";

/**
 * The per-listener hype rate limit.
 *
 * Why a limit exists at all: a hype looks like one cheap tap, but the write
 * path probes the station's own streaming server (`getNowPlaying`) and every
 * hype is a row in the chart. Without a ceiling one signed-in account can walk
 * a station's whole library, or drive a toggle loop that makes the panel hammer
 * Icecast forever. A limit also keeps the chart honest in aggregate: one
 * listener is one vote per track, and a listener who has cast a few hundred
 * votes in a day is not a listener any more.
 *
 * Two deliberate properties, both copied from the auth throttle
 * (src/lib/auth-throttle.ts) because consistency matters more than novelty:
 *
 *   - **Sliding windows, measured from the ledger.** Each window counts the
 *     ledger rows inside it, so there is no fixed-window edge for a flood to
 *     double up across.
 *   - **It fails open.** If the ledger cannot be read, hypes are allowed and
 *     the error is logged. A broken rate limiter must not take the feature
 *     down.
 *
 * The limits themselves are deliberately generous for a real listener — a fan
 * hyping an evening's worth of songs never comes close — and they are plain
 * data, so changing the policy is a one-line edit.
 */

export type HypeWindow = {
  key: string;
  windowSeconds: number;
  limit: number;
  label: string;
};

export const HYPE_LIMITS: readonly HypeWindow[] = [
  { key: "minute", windowSeconds: 60, limit: 10, label: "10 per minute" },
  { key: "hour", windowSeconds: 60 * 60, limit: 60, label: "60 per hour" },
  { key: "day", windowSeconds: 24 * 60 * 60, limit: 200, label: "200 per day" },
];

/** Ledger retention: a listener's own history is pruned to this on each write. */
export const HYPE_LEDGER_RETENTION_DAYS = 7;

export const HYPE_ACTION = "hype";
export const UNHYPE_ACTION = "unhype";
export const BLOCKED_ACTION = "blocked";
export type HypeAction = typeof HYPE_ACTION | typeof UNHYPE_ACTION | typeof BLOCKED_ACTION;

/** A window this listener has used up — what the caller needs to say no. */
export type HypeLimitHit = {
  key: string;
  label: string;
  windowSeconds: number;
  limit: number;
  used: number;
  retryAfterSeconds: number;
};

/** What one window's aggregate query reported. */
export type HypeWindowReading = { key: string; used: number; oldestMs: number | null };

/**
 * Seconds until the oldest write counted in this window falls out of it — the
 * earliest moment the listener can hype again.
 */
export function retryAfterSeconds(
  oldestMs: number,
  windowSeconds: number,
  now: number
): number {
  return Math.max(1, Math.ceil((oldestMs + windowSeconds * 1000 - now) / 1000));
}

/** Evaluate one window: null when there is budget left, else the refusal. */
export function evaluateWindow(
  window: HypeWindow,
  reading: HypeWindowReading | undefined,
  now: number
): HypeLimitHit | null {
  const used = reading?.used ?? 0;
  const oldestMs = reading?.oldestMs ?? null;
  if (used < window.limit || oldestMs === null) return null;
  return {
    key: window.key,
    label: window.label,
    windowSeconds: window.windowSeconds,
    limit: window.limit,
    used,
    retryAfterSeconds: retryAfterSeconds(oldestMs, window.windowSeconds, now),
  };
}

/**
 * The refusal across every configured window, or null when the listener is
 * inside all of them. When more than one window is exhausted the listener has
 * to wait for the *last* one to clear, so the longest wait is the one reported
 * — telling them "10 seconds" when the daily cap is the real blocker would be
 * a lie they would discover by retrying.
 */
export function evaluateLimits(
  readings: HypeWindowReading[],
  now: number
): HypeLimitHit | null {
  const hits = HYPE_LIMITS.map((w) =>
    evaluateWindow(
      w,
      readings.find((r) => r.key === w.key),
      now
    )
  ).filter((hit): hit is HypeLimitHit => hit !== null);
  if (hits.length === 0) return null;
  return hits.reduce((worst, hit) =>
    hit.retryAfterSeconds > worst.retryAfterSeconds ? hit : worst
  );
}

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

/**
 * How many hypes this listener has cast inside each window, and when the oldest
 * one of them was written. One indexed aggregate per window, run together.
 *
 * Fails open: a listener is never blocked because the ledger could not be read.
 */
export async function checkHypeLimit(
  userId: string,
  now = Date.now()
): Promise<HypeLimitHit | null> {
  try {
    const readings = await Promise.all(
      HYPE_LIMITS.map(async (window): Promise<HypeWindowReading> => {
        const rows = await db()
          .select({
            used: sql<number>`count(*)::int`,
            oldest: sql<Date | null>`min(${hypeEvents.ts})`,
          })
          .from(hypeEvents)
          .where(
            and(
              eq(hypeEvents.userId, userId),
              eq(hypeEvents.action, HYPE_ACTION),
              gte(hypeEvents.ts, new Date(now - window.windowSeconds * 1000))
            )
          );
        const row = rows[0];
        return {
          key: window.key,
          used: row?.used ?? 0,
          oldestMs: row?.oldest ? new Date(row.oldest).getTime() : null,
        };
      })
    );
    return evaluateLimits(readings, now);
  } catch (err) {
    console.error("[letsstreamit] hype rate limit unavailable:", (err as Error).message);
    return null;
  }
}

/** How often one listener's refusals are written down — see `noteHypeBlock`. */
export const HYPE_BLOCK_DEDUPE_SECONDS = 60;

/** Trim this listener's ledger to the retention window (indexed, tiny). */
async function pruneLedger(userId: string): Promise<void> {
  await db()
    .delete(hypeEvents)
    .where(
      and(
        eq(hypeEvents.userId, userId),
        lt(hypeEvents.ts, new Date(Date.now() - HYPE_LEDGER_RETENTION_DAYS * 86_400_000))
      )
    );
}

/**
 * Record a write that actually changed the chart — a hype added, or one
 * removed.
 *
 * Only *changes* are recorded, never requests. Asking to hype a track that is
 * already hyped (a double tap, a retried request) or to un-hype one that was
 * never hyped alters nothing at all, so it must cost no budget and grow no
 * ledger: that is what keeps this table proportional to real listener activity
 * instead of to request volume, and it is why a flood of no-op writes leaves
 * nothing behind.
 *
 * Never throws. The reaction itself is already stored by the time this runs —
 * bookkeeping must not turn a successful hype into an error response.
 */
export async function noteHypeChange(opts: {
  userId: string;
  stationId?: string | null;
  trackKey: string;
  action: typeof HYPE_ACTION | typeof UNHYPE_ACTION;
}): Promise<void> {
  try {
    await db().insert(hypeEvents).values({
      userId: opts.userId,
      stationId: opts.stationId ?? null,
      trackKey: opts.trackKey,
      action: opts.action,
    });
    await pruneLedger(opts.userId);
  } catch (err) {
    console.error("[letsstreamit] hype ledger write failed:", (err as Error).message);
  }
}

/**
 * Record that the limit refused this listener.
 *
 * At most one row per listener per minute. Refusals arrive at whatever rate the
 * client sends, so writing one row each would turn the protection into a write
 * amplification problem of its own — the operator needs to know that the rule
 * is firing, and one row a minute says that just as well. Because of this, the
 * admin figure to read is the *number of listeners* refused, not the row count.
 */
export async function noteHypeBlock(opts: {
  userId: string;
  stationId?: string | null;
  trackKey: string;
}): Promise<void> {
  try {
    const recent = await db()
      .select({ id: hypeEvents.id })
      .from(hypeEvents)
      .where(
        and(
          eq(hypeEvents.userId, opts.userId),
          eq(hypeEvents.action, BLOCKED_ACTION),
          gte(hypeEvents.ts, new Date(Date.now() - HYPE_BLOCK_DEDUPE_SECONDS * 1000))
        )
      )
      .limit(1);
    if (recent.length > 0) return;

    await db().insert(hypeEvents).values({
      userId: opts.userId,
      stationId: opts.stationId ?? null,
      trackKey: opts.trackKey,
      action: BLOCKED_ACTION,
    });
    await pruneLedger(opts.userId);
  } catch (err) {
    console.error("[letsstreamit] hype ledger write failed:", (err as Error).message);
  }
}

/** Write attempts the limit refused over the window, for the admin board. */
export async function hypeBlockedStats(
  days = 7
): Promise<{ blocked: number; listeners: number }> {
  try {
    const rows = await db()
      .select({
        blocked: sql<number>`count(*)::int`,
        listeners: sql<number>`count(distinct ${hypeEvents.userId})::int`,
      })
      .from(hypeEvents)
      .where(
        and(
          eq(hypeEvents.action, BLOCKED_ACTION),
          gte(hypeEvents.ts, new Date(Date.now() - days * 86_400_000))
        )
      );
    return rows[0] ?? { blocked: 0, listeners: 0 };
  } catch {
    return { blocked: 0, listeners: 0 };
  }
}
