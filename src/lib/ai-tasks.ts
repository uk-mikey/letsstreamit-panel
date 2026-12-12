import { and, desc, eq, gte, sql } from "drizzle-orm";
import { db } from "./db";
import { healthEvents, listenerStats, mediaFiles, songRequests, stations } from "./schema";
import { stationAccess } from "./stations";
import { stationShows } from "./schedule";
import { recentTracks, topTracks } from "./history";
import { getNowPlaying } from "./nowplaying";
import { AiError, completeWithUserKey } from "./ai-assistant";
import type { SessionUser } from "./auth";
import type { StationRow } from "./types";

/**
 * The one-answer AI tools on the station pages.
 *
 * Each task builds its own small context from the same tables the page shows,
 * asks the account's own key for text, and returns it. Nothing is written back:
 * the owner copies what they want. The digest intro is the only task that runs
 * without a person watching, and it is opt-in per station.
 */
export const AI_TASKS = [
  "explain_error",
  "listener_summary",
  "show_notes",
  "station_copy",
  "request_review",
] as const;

export type AiTaskName = (typeof AI_TASKS)[number];

function isAiTask(value: string): value is AiTaskName {
  return (AI_TASKS as readonly string[]).includes(value);
}

const DAY = 86_400_000;

const dayLabel = (date: Date) => new Date(date).toISOString().slice(5, 16).replace("T", " ");
const clock = (minute: number) =>
  `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

async function explainError(st: typeof stations.$inferSelect) {
  const events = await db()
    .select({ ts: healthEvents.ts, kind: healthEvents.kind, detail: healthEvents.detail })
    .from(healthEvents)
    .where(eq(healthEvents.stationId, st.id))
    .orderBy(desc(healthEvents.ts))
    .limit(6);
  const prompt = [
    `Station: ${st.name} (${st.kind}, engine ${st.engine}).`,
    `Status: ${st.status}; AutoDJ: ${st.autodjEnabled ? "on" : "off"}.`,
    `Last error: ${st.lastError?.replace(/\s+/g, " ").trim() || "No error is recorded."}`,
    events.length > 0
      ? `Health events, newest first:\n${events
          .map((e) => `${new Date(e.ts).toISOString().slice(0, 16).replace("T", " ")} ${e.kind}: ${e.detail}`)
          .join("\n")}`
      : "Health events: none recorded.",
    "For context only: the panel controls the stream engine, the AutoDJ, the media library, the schedule and the listener stats.",
  ].join("\n");
  return {
    system:
      "You are a broadcast engineer explaining a fault to a radio station owner. Use plain English. In 3 to 6 short sentences: say what the error means, the likely causes, and what to check in the panel. Do not claim you changed anything. If the error text is vague, say which detail would narrow it down.",
    prompt,
  };
}

async function listenerSummary(st: typeof stations.$inferSelect) {
  const since = new Date(Date.now() - 14 * DAY);
  const rows = await db()
    .select({
      day: sql<string>`to_char(date_trunc('day', ${listenerStats.ts}), 'YYYY-MM-DD')`,
      average: sql<number>`round(avg(${listenerStats.listeners}))::int`,
      peak: sql<number>`max(${listenerStats.peak})::int`,
    })
    .from(listenerStats)
    .where(and(eq(listenerStats.stationId, st.id), gte(listenerStats.ts, since)))
    .groupBy(sql`date_trunc('day', ${listenerStats.ts})`)
    .orderBy(sql`date_trunc('day', ${listenerStats.ts})`);
  const now = await getNowPlaying(st as unknown as StationRow).catch(() => null);
  const prompt = [
    `Station: ${st.name}. Status: ${st.status}. Listeners now: ${now?.listeners ?? "unknown"}.`,
    rows.length > 0
      ? `Daily listeners for the last 14 days (UTC), oldest first:\n${rows
          .map((r) => `${r.day}: average ${r.average ?? 0}, peak ${r.peak ?? 0}`)
          .join("\n")}`
      : "No listener samples are recorded for the last 14 days.",
  ].join("\n");
  return {
    system:
      "You write a short operator's summary of a radio station's listeners. Use 3 short sentences: how busy the station was, the trend between the first week and the second, and one concrete thing to check or try. Use only the numbers given. Do not invent causes for a change.",
    prompt,
  };
}

async function showNotes(st: typeof stations.$inferSelect, showId?: string | null) {
  const shows = await stationShows(st.id);
  const show = showId ? shows.find((s) => s.id === showId) : shows[0];
  if (!show) {
    throw new AiError(400, "Add a show on the Schedule tab first, then draft its notes.");
  }
  const tracks = await recentTracks(st.id, 20);
  const prompt = [
    `Station: ${st.name}${st.genre ? ` (${st.genre})` : ""}.`,
    `Show: ${show.title}${show.djName ? `, with ${show.djName}` : ""}.`,
    `Weekly slot: ${DAYS[show.dayOfWeek] ?? "?"} ${clock(show.startMinute)}–${clock(show.endMinute)} ${st.timezone || "UTC"}.`,
    show.description ? `Show description: ${show.description}` : "No show description yet.",
    tracks.length > 0
      ? `Latest tracks recorded on this station, newest first:\n${tracks
          .map((t) => `${dayLabel(t.startedAt)} ${t.artist ? `${t.artist} — ` : ""}${t.title}`)
          .join("\n")}`
      : "No tracks are recorded yet.",
  ].join("\n");
  return {
    system:
      "Write show notes for a radio station page. Start with a two-sentence introduction that uses the show title and the DJ name. Then a plain-text bullet list of the latest tracks given, each line '- Artist — Title'. Use only those tracks; if none are listed, say the track list is not available yet. Keep it under 180 words. No markdown headings, no hashtags, no invented guests or dates.",
    prompt,
  };
}

async function stationCopy(st: typeof stations.$inferSelect, kind?: string | null) {
  const wanted = kind === "about" || kind === "social" ? kind : "tagline";
  const [top, shows, now] = await Promise.all([
    topTracks(st.id, 30, 5).catch(() => []),
    stationShows(st.id).catch(() => []),
    getNowPlaying(st as unknown as StationRow).catch(() => null),
  ]);
  const prompt = [
    `Station name: ${st.name}.`,
    st.genre ? `Genre: ${st.genre}.` : "Genre: not set.",
    st.tagline ? `Current tagline: ${st.tagline}.` : "Current tagline: none.",
    `Status: ${st.status}. Listeners now: ${now?.listeners ?? "unknown"}.`,
    shows.length > 0
      ? `Shows: ${shows
          .slice(0, 6)
          .map((s) => `${DAYS[s.dayOfWeek] ?? "?"} ${clock(s.startMinute)} ${s.title}${s.djName ? ` (${s.djName})` : ""}`)
          .join("; ")}.`
      : "Shows: none scheduled.",
    top.length > 0
      ? `Most played this month: ${top.map((t) => `${t.artist ? `${t.artist} — ` : ""}${t.title}`).join("; ")}.`
      : "Most played: not available.",
  ].join("\n");
  const system =
    wanted === "about"
      ? "Write a short about text for a radio station page: 60 to 90 words of plain text. Use only the facts given. Do not invent a city, a genre, a prize or a guest. No hashtags, no headings, no quotes around the text."
      : wanted === "social"
        ? "Write one social media post for a radio station: 220 characters or fewer, one or two sentences, then three relevant hashtags. Use only the facts given. Do not invent a date, a guest or a giveaway."
        : "Write one tagline for a radio station: one line, 60 characters or fewer, no quotation marks, no hashtags. Make it specific to the facts given.";
  return { system, prompt };
}

async function requestReview(st: typeof stations.$inferSelect) {
  const pending = await db()
    .select({
      track: songRequests.track,
      requestedBy: songRequests.requestedBy,
      note: songRequests.note,
      createdAt: songRequests.createdAt,
    })
    .from(songRequests)
    .where(and(eq(songRequests.stationId, st.id), eq(songRequests.status, "pending")))
    .orderBy(desc(songRequests.createdAt))
    .limit(25);
  if (pending.length === 0) {
    throw new AiError(400, "There are no pending requests to review.");
  }
  const library = await db()
    .select({ title: mediaFiles.title, artist: mediaFiles.artist })
    .from(mediaFiles)
    .where(eq(mediaFiles.stationId, st.id))
    .limit(400);
  const prompt = [
    `Station: ${st.name}. Pending song requests (${pending.length}):`,
    ...pending.map(
      (r, i) =>
        `${i + 1}. "${r.track}"${r.requestedBy ? ` from ${r.requestedBy}` : ""}${r.note ? ` — note: ${r.note}` : ""}`
    ),
    library.length > 0
      ? `Tracks already in the library: ${library
          .slice(0, 300)
          .map((t) => `${t.artist ? `${t.artist} — ` : ""}${t.title ?? ""}`)
          .join("; ")}`
      : "The library is empty.",
  ].join("\n");
  return {
    system:
      "Review these song requests for a radio operator. Point out exact duplicates, likely spam or rude notes, and requests for tracks already in the library. Write one line per concern: 'Track — reason'. End with 'Suggest approve: …' and 'Suggest reject: …'. Do not change any status, and do not invent tracks. Keep it under 200 words.",
    prompt,
  };
}

/** Validate, build the context for one task and return the model's text. */
export async function runAiTask(
  user: SessionUser,
  input: { task: string; stationId: string; showId?: string | null; kind?: string | null }
): Promise<string> {
  if (!isAiTask(input.task)) throw new AiError(400, "Unknown AI task.");
  const access = await stationAccess(user, input.stationId);
  if (!access) throw new AiError(404, "Station not found.");
  const st = access.st;

  const built =
    input.task === "explain_error"
      ? await explainError(st)
      : input.task === "listener_summary"
        ? await listenerSummary(st)
        : input.task === "show_notes"
          ? await showNotes(st, input.showId)
          : input.task === "station_copy"
            ? await stationCopy(st, input.kind)
            : await requestReview(st);

  const text = await completeWithUserKey(user.id, built);
  return text.trim().slice(0, 4000);
}
