import { and, desc, eq, gte, sql } from "drizzle-orm";
import { db } from "./db";
import { integrationValue } from "./integration-env";
import { notificationLog, shows, stationFollows, stations } from "./schema";
import { upcomingShows } from "./schedule-shared";

/**
 * Notifications (feature 2) — show reminders, go-live announcements and
 * "your request is playing". Delivered through Knock when KNOCK_API_KEY is
 * set (email / push / SMS / in-app with preference handling); otherwise every
 * notification is written to the local log so the panel keeps working and the
 * Debug tab shows exactly what would have been sent.
 *
 * Credential: KNOCK_API_KEY — set in Admin → Integrations, or in the server's
 * own environment, which wins (src/lib/integration-env.ts).
 */

export type NotifyEvent =
  | "silence_alert"
  | "show_reminder"
  | "station_live"
  | "request_playing"
  | "artist_playing"
  | "membership_started";

export type NotifyInput = {
  /** Account id the notification is for (Knock recipient / listener). */
  recipientId?: string | null;
  /** Human label for the log when there is no account (e.g. an email). */
  recipientLabel?: string | null;
  data: Record<string, unknown>;
  /** Email address used only when Knock is configured. */
  email?: string | null;
};

export function knockConfigured(): boolean {
  return integrationValue("KNOCK_API_KEY") !== "";
}

/** Send (or log) one notification. Never throws — callers are schedulers. */
export async function notify(event: NotifyEvent, input: NotifyInput): Promise<void> {
  const payload = JSON.stringify(input.data).slice(0, 2000);
  let channel = "log";
  let status = "logged";

  if (knockConfigured() && input.recipientId) {
    channel = "knock";
    try {
      const res = await fetch(
        `https://api.knock.app/v1/workflows/${encodeURIComponent(event)}/trigger`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${integrationValue("KNOCK_API_KEY")}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            recipients: [input.recipientId],
            data: input.data,
            ...(input.email ? { actor: null, tenant: null } : {}),
          }),
          signal: AbortSignal.timeout(10_000),
        }
      );
      status = res.ok ? "sent" : `http ${res.status}`;
    } catch (err) {
      status = `error: ${(err as Error).message}`.slice(0, 120);
    }
  }

  try {
    await db().insert(notificationLog).values({
      event,
      recipient: input.recipientLabel ?? input.recipientId ?? null,
      channel,
      payload,
      status,
    });
  } catch {
    /* notifications must never break the caller */
  }
}

export async function recentNotifications(limit = 50) {
  return await db()
    .select()
    .from(notificationLog)
    .orderBy(desc(notificationLog.ts))
    .limit(limit);
}

/**
 * Remind followers about shows starting within the next 15 minutes. Called by
 * the scheduler tick; dedupes per recipient+show for 20 hours so a reminder is
 * sent once per occurrence.
 */
export async function remindUpcomingShows(): Promise<number> {
  const now = new Date();
  const rows = await db().select({ show: shows, timezone: stations.timezone }).from(shows).innerJoin(stations, eq(shows.stationId, stations.id));
  const soon = upcomingShows(rows.map((r) => ({ ...r.show, timezone: r.timezone })), now, rows.length).filter((s) => s.delta > 0 && s.delta <= 15);
  if (soon.length === 0) return 0;

  let sent = 0;
  for (const { show, delta } of soon) {
    const followers = await db()
      .select({ userId: stationFollows.userId })
      .from(stationFollows)
      .where(and(eq(stationFollows.stationId, show.stationId), eq(stationFollows.notifyShows, true)));
    if (followers.length === 0) continue;

    const stRows = await db().select().from(stations).where(eq(stations.id, show.stationId)).limit(1);
    const st = stRows[0];
    if (!st) continue;

    const since = new Date(Date.now() - 20 * 60 * 60 * 1000);
    for (const f of followers) {
      const already = await db()
        .select({ id: notificationLog.id })
        .from(notificationLog)
        .where(
          and(
            eq(notificationLog.event, "show_reminder"),
            eq(notificationLog.recipient, f.userId),
            gte(notificationLog.ts, since),
            sql`${notificationLog.payload} like ${`%${show.id}%`}`
          )
        )
        .limit(1);
      if (already[0]) continue;
      await notify("show_reminder", {
        recipientId: f.userId,
        recipientLabel: f.userId,
        data: {
          showId: show.id,
          title: show.title,
          stationName: st.name,
          stationSlug: st.slug,
          startsInMinutes: delta,
          timezone: show.timezone,
        },
      });
      sent++;
    }
  }
  return sent;
}
