/**
 * Scheduled station email — the weekly listener digest, and the monthly rights
 * report to the owner.
 *
 * Both are the same machinery: a switch, a day and an hour, and a record of when
 * it last went out, so a restart in the middle of the week cannot send Tuesday's
 * digest three times. The scheduler calls `runDueStationEmail()` on its hourly
 * gate (src/lib/scheduler.ts).
 *
 * The digest goes to the station's newsletter subscribers — the local list built
 * by the public newsletter form, not a copy of somebody's mailing list — and
 * carries only what the panel already knows: this week's shows, the newest
 * episodes and the most-played tracks. Mail is text-only (src/lib/mailer.ts sends
 * text), which is also the honest shape for a digest that has to survive small
 * screens and screen readers.
 */
import { and, eq, gte, sql } from "drizzle-orm";
import { db } from "./db";
import { listenerStats, newsletterSubscribers, stationEmailJobs, stations } from "./schema";
import { appName, appUrl, sendMail, type MailResult } from "./mailer";
import { stationShows } from "./schedule";
import { fmtMinute } from "./schedule-shared";
import { listRecordings } from "./recordings";
import { topTracks } from "./history";
import { monthRange, rightsCsv, rightsReport, rightsSummary } from "./rights";
import { completeForOwner } from "./ai-assistant";

export type EmailJobs = typeof stationEmailJobs.$inferSelect;

const DEFAULTS = {
  digestEnabled: false,
  digestDay: 1,
  digestHour: 9,
  digestLastSentAt: null as Date | null,
  aiSummary: false,
  rightsEnabled: false,
  rightsLastSentAt: null as Date | null,
};

export type DigestSettings = typeof DEFAULTS;

export const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

/** Monday-based weekday index (0=Monday), matching `shows.day_of_week`. */
export function weekdayIndex(date: Date): number {
  return (date.getUTCDay() + 6) % 7;
}

export async function digestSettings(stationId: string): Promise<DigestSettings> {
  const rows = await db().select().from(stationEmailJobs).where(eq(stationEmailJobs.stationId, stationId)).limit(1);
  if (!rows[0]) return { ...DEFAULTS };
  return {
    digestEnabled: rows[0].digestEnabled,
    digestDay: rows[0].digestDay,
    digestHour: rows[0].digestHour,
    digestLastSentAt: rows[0].digestLastSentAt,
    aiSummary: rows[0].aiSummary,
    rightsEnabled: rows[0].rightsEnabled,
    rightsLastSentAt: rows[0].rightsLastSentAt,
  };
}

export type SettingsPatch = Partial<
  Pick<DigestSettings, "digestEnabled" | "digestDay" | "digestHour" | "aiSummary" | "rightsEnabled">
>;

export async function saveDigestSettings(stationId: string, patch: SettingsPatch): Promise<DigestSettings> {
  const day = Math.min(6, Math.max(0, Math.round(patch.digestDay ?? 1)));
  const hour = Math.min(23, Math.max(0, Math.round(patch.digestHour ?? 9)));
  const current = await digestSettings(stationId);
  const next = {
    digestEnabled: patch.digestEnabled ?? current.digestEnabled,
    digestDay: day,
    digestHour: hour,
    aiSummary: patch.aiSummary ?? current.aiSummary,
    rightsEnabled: patch.rightsEnabled ?? current.rightsEnabled,
  };
  await db()
    .insert(stationEmailJobs)
    .values({ stationId, ...next })
    .onConflictDoUpdate({
      target: stationEmailJobs.stationId,
      set: { ...next, updatedAt: new Date() },
    });
  return digestSettings(stationId);
}

/** Is the weekly digest due now? Never twice inside six days, whatever the clock does. */
export function digestDue(settings: DigestSettings, now = new Date()): boolean {
  if (!settings.digestEnabled) return false;
  if (settings.digestLastSentAt && now.getTime() - settings.digestLastSentAt.getTime() < 6 * 86_400_000) return false;
  return weekdayIndex(now) === settings.digestDay && now.getUTCHours() >= settings.digestHour;
}

/** The monthly rights report: on the 1st, at or after 06:00 UTC, at most once in 27 days. */
export function rightsDue(settings: DigestSettings, now = new Date()): boolean {
  if (!settings.rightsEnabled) return false;
  if (settings.rightsLastSentAt && now.getTime() - settings.rightsLastSentAt.getTime() < 27 * 86_400_000) return false;
  return now.getUTCDate() === 1 && now.getUTCHours() >= 6;
}

export type DigestContent = {
  stationName: string;
  tagline: string;
  url: string;
  isLive: boolean;
  shows: { day: string; start: string; end: string; title: string; dj: string }[];
  episodes: { title: string; when: string; url: string }[];
  tracks: { title: string; artist: string; plays: number }[];
};

/**
 * The next seven days of shows, from the weekly schedule, starting today.
 * Pure so the text can be checked without a database.
 */
export function upcomingShows(
  list: { title: string; dayOfWeek: number; startMinute: number; endMinute: number; djName?: string | null }[],
  now = new Date()
): DigestContent["shows"] {
  const today = weekdayIndex(now);
  const out: DigestContent["shows"] = [];
  for (let offset = 0; offset < 7; offset += 1) {
    const day = (today + offset) % 7;
    for (const show of list.filter((s) => s.dayOfWeek === day)) {
      out.push({
        day: offset === 0 ? "Today" : offset === 1 ? "Tomorrow" : WEEKDAYS[day],
        start: fmtMinute(show.startMinute),
        end: fmtMinute(show.endMinute),
        title: show.title,
        dj: show.djName ?? "",
      });
    }
  }
  return out;
}

/** The digest as an email. Pure: everything it needs is passed in. */
export function digestText(content: DigestContent, intro = ""): { subject: string; text: string } {
  const lines: string[] = [
    `${content.stationName} — this week`,
    content.tagline ? content.tagline : "",
    ...(intro.trim() ? ["", intro.trim()] : []),
    "",
    content.isLive ? "On air now. Turn it up." : "Back on air this week.",
    `Listen: ${content.url}`,
    "",
  ];
  if (content.shows.length > 0) {
    lines.push("SHOWS THIS WEEK");
    for (const show of content.shows) {
      lines.push(`  ${show.day} · ${show.start}–${show.end} · ${show.title}${show.dj ? ` with ${show.dj}` : ""}`);
    }
    lines.push("");
  }
  if (content.episodes.length > 0) {
    lines.push("FRESH EPISODES");
    for (const ep of content.episodes) lines.push(`  ${ep.title} (${ep.when})\n  ${ep.url}`);
    lines.push("");
  }
  if (content.tracks.length > 0) {
    lines.push("MOST PLAYED");
    for (const track of content.tracks) {
      lines.push(`  ${track.artist ? `${track.artist} — ` : ""}${track.title} · ${track.plays} plays`);
    }
    lines.push("");
  }
  lines.push(`— ${content.stationName}, sent by ${appName()}`);
  lines.push("Reply with “unsubscribe” and you will be taken off this list.");
  return {
    // One line, always: a station name is owner-supplied text, and a subject is a
    // mail header — a newline in it is the classic header-injection slot.
    subject: `${content.stationName} — ${content.shows.length > 0 ? "this week on air" : "new episodes and most played"}`.replace(
      /[\r\n]+/g,
      " "
    ),
    text: lines.filter((line, i, all) => !(line === "" && all[i - 1] === "")).join("\n"),
  };
}

async function buildContent(st: typeof stations.$inferSelect): Promise<DigestContent> {
  const [shows, recordings, tracks] = await Promise.all([
    stationShows(st.id),
    listRecordings(st.id, 5),
    topTracks(st.id, 30, 5),
  ]);
  const base = `${await appUrl()}/s/${st.slug || st.id}`;
  return {
    stationName: st.name,
    tagline: st.tagline || "",
    url: base,
    isLive: st.status === "running",
    shows: upcomingShows(shows.map((s) => ({ ...s, djName: s.djName }))),
    episodes: recordings.map((r) => ({
      title: r.title,
      when: new Date(r.createdAt).toISOString().slice(0, 10),
      url: `${base}/episodes`,
    })),
    tracks: tracks.map((t) => ({ title: t.title, artist: t.artist ?? "", plays: t.plays })),
  };
}

/** The exact email the next send would produce, for the settings card's preview. */
export async function digestPreview(stationId: string): Promise<{ subject: string; text: string } | null> {
  const rows = await db().select().from(stations).where(eq(stations.id, stationId)).limit(1);
  if (!rows[0]) return null;
  return digestText(await buildContent(rows[0]));
}

/**
 * The optional two-sentence intro. Public data only: the email goes to the
 * station's newsletter subscribers, not to the owner. A missing key, a switched
 * off AI section or any provider error means an email without the intro.
 */
async function introFor(st: typeof stations.$inferSelect, content: DigestContent): Promise<string> {
  const since = new Date(Date.now() - 7 * 86_400_000);
  const week = await db()
    .select({
      average: sql<number>`round(avg(${listenerStats.listeners}))::int`,
      peak: sql<number>`max(${listenerStats.peak})::int`,
    })
    .from(listenerStats)
    .where(and(eq(listenerStats.stationId, st.id), gte(listenerStats.ts, since)));
  const listeners = week[0] ?? null;
  const text = await completeForOwner(st.userId, {
    system:
      "You write a two-sentence introduction for a radio station's weekly email. Warm and plain, no hype, no hashtags, no invented facts, under 45 words. Mention how busy the station was in one short clause, using the listener numbers. Do not start with 'Welcome'. Write the introduction only.",
    prompt: [
      `Station: ${content.stationName}. Tagline: ${content.tagline || "none"}.`,
      `On air now: ${content.isLive ? "yes" : "no"}.`,
      listeners
        ? `Listeners in the last 7 days: average ${listeners.average ?? 0}, peak ${listeners.peak ?? 0}.`
        : "No listener samples in the last 7 days.",
      content.shows.length > 0
        ? `Shows this week: ${content.shows.slice(0, 4).map((s) => s.title).join(", ")}.`
        : "No shows are scheduled this week.",
      content.tracks.length > 0
        ? `Most played: ${content.tracks.slice(0, 3).map((t) => t.title).join(", ")}.`
        : "No track chart is available.",
    ].join("\n"),
  });
  return text?.replace(/\s+/g, " ").trim().slice(0, 400) ?? "";
}

export type SendOutcome = { sent: number; skipped: string | null; outcome: MailResult | null };

/**
 * Send the digest now. Without `to` it goes to the station's newsletter
 * subscribers; with `to` it is a single test message and nothing is recorded as
 * sent, so testing does not silence this week's real one.
 */
export async function sendDigest(
  stationId: string,
  options: { to?: string | null } = {}
): Promise<SendOutcome> {
  const rows = await db().select().from(stations).where(eq(stations.id, stationId)).limit(1);
  const st = rows[0];
  if (!st) return { sent: 0, skipped: "Station not found.", outcome: null };
  const content = await buildContent(st);
  const settings = await digestSettings(st.id);
  const intro = settings.aiSummary ? await introFor(st, content) : "";
  const { subject, text } = digestText(content, intro);

  let recipients: string[];
  if (options.to) {
    recipients = [options.to];
  } else {
    const subs = await db()
      .selectDistinct({ email: newsletterSubscribers.email })
      .from(newsletterSubscribers)
      .where(eq(newsletterSubscribers.stationId, stationId))
      .limit(200);
    recipients = subs.map((s) => s.email).filter((e) => typeof e === "string" && e.includes("@"));
  }
  if (recipients.length === 0) {
    return { sent: 0, skipped: "No newsletter subscribers yet — the public newsletter form fills this list.", outcome: null };
  }

  let sent = 0;
  let last: MailResult | null = null;
  for (const email of recipients) {
    last = await sendMail(email, subject, text);
    if (last.ok) sent += 1;
  }
  if (!options.to) {
    await db()
      .update(stationEmailJobs)
      .set({ digestLastSentAt: new Date(), updatedAt: new Date() })
      .where(eq(stationEmailJobs.stationId, stationId));
  }
  return { sent, skipped: null, outcome: last };
}

export type RightsOutcome = { sent: boolean; skipped: string | null; plays: number };

/** Email the owner the month's play log with ISRCs. */
export async function sendRightsReport(stationId: string, options: { to?: string | null } = {}): Promise<RightsOutcome> {
  const rows = await db().select().from(stations).where(eq(stations.id, stationId)).limit(1);
  const st = rows[0];
  if (!st) return { sent: false, skipped: "Station not found.", plays: 0 };
  const owner = await db().execute<{ email: string }>(sql`SELECT email FROM users WHERE id = ${st.userId} LIMIT 1`);
  const recipient = options.to || owner.rows[0]?.email;
  if (!recipient) return { sent: false, skipped: "The owner has no email address.", plays: 0 };

  const range = monthRange();
  const report = await rightsReport(st.id, range);
  const plays = report.reduce((sum, r) => sum + r.plays, 0);
  // Mail carries the CSV inline (the transport sends text only). A very busy
  // month can produce thousands of titles, so the emailed copy is capped and says
  // so — a 2 MB message is a message a relay rejects, which is worse than a
  // truncated one with a link to the full export.
  const EMAIL_ROW_CAP = 500;
  const csv = rightsCsv({ name: st.name, slug: st.slug }, range, report.slice(0, EMAIL_ROW_CAP));
  const text = [
    `${st.name} — rights report for ${range.from.toISOString().slice(0, 7)}`,
    "",
    rightsSummary(report),
    "",
    report.length > EMAIL_ROW_CAP
      ? `The CSV below lists the first ${EMAIL_ROW_CAP} of ${report.length} titles; the complete file is at Admin → Fans → Download CSV.`
      : "The full CSV (with ISRCs) is below.",
    "",
    csv,
  ].join("\n");
  const subject = `${st.name} — rights report ${range.from.toISOString().slice(0, 7)}`.replace(/[\r\n]+/g, " ");
  const outcome = await sendMail(recipient, subject, text);
  if (!outcome.ok) return { sent: false, skipped: outcome.error ?? "Mail failed.", plays };
  if (!options.to) {
    await db()
      .update(stationEmailJobs)
      .set({ rightsLastSentAt: new Date(), updatedAt: new Date() })
      .where(eq(stationEmailJobs.stationId, stationId));
  }
  return { sent: true, skipped: null, plays };
}

/**
 * One pass for the scheduler: every station whose digest or rights report is
 * due. Each station is isolated — one broken station must not stop the others,
 * and a mail failure is reported, not thrown.
 */
export async function runDueStationEmail(now = new Date()): Promise<{ digests: number; rights: number }> {
  const jobs = await db().select().from(stationEmailJobs);
  if (jobs.length === 0) return { digests: 0, rights: 0 };
  const stationsById = new Map(
    (await db().select({ id: stations.id, ownerId: stations.userId }).from(stations)).map((s) => [s.id, s])
  );
  let digests = 0;
  let rights = 0;
  for (const job of jobs) {
    if (!stationsById.has(job.stationId)) continue;
    const settings: DigestSettings = {
      digestEnabled: job.digestEnabled,
      digestDay: job.digestDay,
      digestHour: job.digestHour,
      digestLastSentAt: job.digestLastSentAt,
      aiSummary: job.aiSummary,
      rightsEnabled: job.rightsEnabled,
      rightsLastSentAt: job.rightsLastSentAt,
    };
    try {
      if (digestDue(settings, now)) {
        const result = await sendDigest(job.stationId);
        if (result.sent > 0) digests += 1;
      }
      if (rightsDue(settings, now)) {
        const result = await sendRightsReport(job.stationId);
        if (result.sent) rights += 1;
      }
    } catch (err) {
      console.warn(`[digest] station ${job.stationId} failed:`, (err as Error).message);
    }
  }
  return { digests, rights };
}

/** Subscriber count for the settings card. */
export async function digestAudience(stationId: string): Promise<number> {
  const rows = await db()
    .select({ n: sql<number>`count(distinct ${newsletterSubscribers.email})::int` })
    .from(newsletterSubscribers)
    .where(and(eq(newsletterSubscribers.stationId, stationId)));
  return rows[0]?.n ?? 0;
}
