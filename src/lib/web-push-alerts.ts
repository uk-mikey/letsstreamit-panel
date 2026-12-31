/**
 * Web Push alerts for admins and DJs: "your show starts soon" and "a stream
 * went down".
 *
 * `tickWebPush()` is called by the scheduler once a minute (src/lib/scheduler.ts)
 * and never throws — an alert is best-effort and must not stop the engine poll.
 *
 * Every send is claimed in `web_push_log` first (unique per user, kind and
 * dedupe key). The claim is what makes a notification fire once even though
 * the scheduler ticks every minute and a restart re-runs the same window.
 *
 * Only accounts with a live browser subscription receive anything: a user who
 * never enabled alerts gets no log row and no push, so turning alerts on later
 * does not replay the past.
 */
import { and, eq, gte, inArray, isNotNull, lt, sql } from "drizzle-orm";
import { db } from "./db";
import { healthEvents, shows, stations, users } from "./schema";
import { fmtMinute, upcomingShows } from "./schedule-shared";
import { removeSubscriptionById, webPushLog, webPushSubscriptions } from "./web-push-store";
import { sendWebPush, type WebPushSubscription } from "./web-push";

/** A show starting within this many minutes triggers its shift reminder. */
const SHIFT_WINDOW_MIN = 10;
/** A stream-down event is alerted if it happened within this many minutes. */
const ALERT_WINDOW_MIN = 15;
/** Log rows are kept a week — enough to suppress a repeat across restarts. */
const LOG_RETENTION_DAYS = 7;
/** Bound the work one tick can do, however many events piled up. */
const MAX_EVENTS_PER_TICK = 50;

export type WebPushTickResult = { shifts: number; alerts: number };

type PushMessage = { title: string; body: string; url: string };

/**
 * Claim a dedupe slot and deliver one message to the user's subscriptions
 * that match `filter`. Returns the number of notifications the push service
 * accepted. A claimed slot is not released on a transient network error —
 * retrying every minute for ten minutes would be worse than one missed alert.
 */
async function deliver(
  userId: string,
  kind: "shift" | "alert",
  dedupeKey: string,
  message: PushMessage,
  filter: { wantsShift?: boolean; wantsAlerts?: boolean }
): Promise<number> {
  const subs = await db()
    .select()
    .from(webPushSubscriptions)
    .where(
      and(
        eq(webPushSubscriptions.userId, userId),
        filter.wantsShift ? eq(webPushSubscriptions.wantsShift, true) : undefined,
        filter.wantsAlerts ? eq(webPushSubscriptions.wantsAlerts, true) : undefined
      )
    );
  if (subs.length === 0) return 0;

  const claim = await db()
    .insert(webPushLog)
    .values({ userId, kind, dedupeKey })
    .onConflictDoNothing()
    .returning({ id: webPushLog.id });
  if (claim.length === 0) return 0;

  let sent = 0;
  for (const sub of subs) {
    const target: WebPushSubscription = { endpoint: sub.endpoint, p256dh: sub.p256dh, auth: sub.auth };
    const result = await sendWebPush(target, {
      title: message.title,
      body: message.body,
      url: message.url,
      tag: `${kind}:${dedupeKey}`.slice(0, 120),
    });
    if (result.ok) {
      sent += 1;
    } else if (result.gone) {
      await removeSubscriptionById(sub.id).catch(() => {});
    }
  }
  return sent;
}

/** "Your show starts at HH:MM" for shows beginning within the next ten minutes. */
async function alertShiftStarts(now: Date): Promise<number> {
  const rows = await db()
    .select({ show: shows, timezone: stations.timezone, stationName: stations.name })
    .from(shows)
    .innerJoin(stations, eq(shows.stationId, stations.id))
    .where(isNotNull(shows.userId));
  if (rows.length === 0) return 0;

  const soon = upcomingShows(
    rows.map((r) => ({ ...r.show, timezone: r.timezone })),
    now,
    rows.length
  ).filter((s) => s.delta > 0 && s.delta <= SHIFT_WINDOW_MIN);

  let sent = 0;
  for (const { show, delta } of soon.slice(0, MAX_EVENTS_PER_TICK)) {
    const presenter = show.userId;
    if (!presenter) continue;
    const row = rows.find((r) => r.show.id === show.id);
    if (!row) continue;
    // The occurrence, rounded to the minute, is the dedupe key: every tick
    // inside the ten-minute window computes the same minute for the same show.
    const occurrence = Math.round((now.getTime() + delta * 60_000) / 60_000);
    const minutes = Math.max(1, Math.round(delta));
    sent += await deliver(
      presenter,
      "shift",
      `shift:${show.id}:${occurrence}`,
      {
        title: `Your show starts at ${fmtMinute(show.startMinute)}`,
        body: `${show.title} on ${row.stationName} starts in ${minutes} min.`,
        url: `/dashboard/stations/${show.stationId}/studio`,
      },
      { wantsShift: true }
    );
  }
  return sent;
}

/**
 * "Stream down: <station>" for a recent `down` (or `alerted`) health event.
 * Recipients are the station owner and every active admin account — the two
 * groups that can restart an engine.
 */
async function alertStreamProblems(now: Date): Promise<number> {
  const since = new Date(now.getTime() - ALERT_WINDOW_MIN * 60_000);
  const events = await db()
    .select({
      id: healthEvents.id,
      kind: healthEvents.kind,
      detail: healthEvents.detail,
      stationId: stations.id,
      stationName: stations.name,
      ownerId: stations.userId,
    })
    .from(healthEvents)
    .innerJoin(stations, eq(healthEvents.stationId, stations.id))
    .where(and(inArray(healthEvents.kind, ["down", "alerted"]), gte(healthEvents.ts, since)))
    .orderBy(healthEvents.id)
    .limit(MAX_EVENTS_PER_TICK);
  if (events.length === 0) return 0;

  const admins = await db()
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.role, "admin"), eq(users.suspended, false)));
  const adminIds = admins.map((a) => a.id);

  let sent = 0;
  for (const event of events) {
    const recipients = Array.from(new Set([event.ownerId, ...adminIds].filter((id): id is string => !!id)));
    const body =
      event.kind === "down"
        ? event.detail || "The engine stopped answering."
        : event.detail || "The station reported a stream problem.";
    for (const userId of recipients) {
      sent += await deliver(
        userId,
        "alert",
        `health:${event.id}`,
        {
          title: `Stream down: ${event.stationName}`,
          body,
          url: `/dashboard/stations/${event.stationId}/health`,
        },
        { wantsAlerts: true }
      );
    }
  }
  return sent;
}

let lastPruneAt = 0;

/** Drop old dedupe rows at most once an hour per process. */
async function pruneLog(now: Date): Promise<void> {
  if (now.getTime() - lastPruneAt < 3_600_000) return;
  lastPruneAt = now.getTime();
  const cutoff = new Date(now.getTime() - LOG_RETENTION_DAYS * 86_400_000);
  await db().delete(webPushLog).where(lt(webPushLog.sentAt, cutoff));
}

/** Scheduler entry point. Never throws. */
export async function tickWebPush(now = new Date()): Promise<WebPushTickResult> {
  const result: WebPushTickResult = { shifts: 0, alerts: 0 };
  try {
    result.shifts = await alertShiftStarts(now);
  } catch (err) {
    console.warn("[web-push] shift reminders failed:", (err as Error).message);
  }
  try {
    result.alerts = await alertStreamProblems(now);
  } catch (err) {
    console.warn("[web-push] stream alerts failed:", (err as Error).message);
  }
  try {
    await pruneLog(now);
  } catch (err) {
    console.warn("[web-push] log prune failed:", (err as Error).message);
  }
  return result;
}

/** Count of subscriptions for one account (diagnostics for the settings card). */
export async function subscriptionCount(userId: string): Promise<number> {
  const rows = await db()
    .select({ n: sql<number>`count(*)::int` })
    .from(webPushSubscriptions)
    .where(eq(webPushSubscriptions.userId, userId));
  return rows[0]?.n ?? 0;
}
