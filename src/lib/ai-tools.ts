import { and, eq, gte, ilike, inArray, isNotNull, or, sql } from "drizzle-orm";
import { db } from "./db";
import { listenerStats, mediaFiles, stationCrew, stations } from "./schema";
import { crewStationIds } from "./crew";
import { getNowPlaying } from "./nowplaying";
import { recentTracks, topTracks } from "./history";
import { stationShows } from "./schedule";
import type { StationRow } from "./types";
import type { AiLookup } from "./ai-response";

/**
 * The read-only look-ups the assistant may ask for.
 *
 * The chat's context is a summary. When a question needs more — one station's
 * latest tracks, a day-by-day listener series, a library search — the model
 * answers with a `[[lookup]]` block and `ai-assistant.ts` calls this module.
 * Every look-up re-checks access against the same tables the dashboard reads,
 * so a crafted station id cannot show a station the account cannot open.
 */

/** The rules the model reads. Kept beside the implementation they describe. */
export const LOOKUP_GUIDE = [
  "Look-up tools (use only when the panel data genuinely lacks the answer):",
  '- station_detail {"stationId":"<id>"} — status, source, listeners, last error, schedule, 30-day top tracks and the latest tracks.',
  '- listener_series {"stationId":"<id>","days":7} — daily average and peak listeners. days is 7 or 30.',
  '- library_search {"query":"<text>"} — tracks in this account\'s media library matching a title or artist.',
  'To use one, reply with exactly this and nothing else: [[lookup]]{"tool":"station_detail","args":{"stationId":"…"}}[[/lookup]]',
  "Use only station ids that appear in the panel data. Never invent one. After one result, answer the question.",
].join("\n");

const DAY = 86_400_000;

async function stationFor(userId: string, role: string, stationId: string) {
  const rows = await db().select().from(stations).where(eq(stations.id, stationId)).limit(1);
  const st = rows[0];
  if (!st) return null;
  if (role === "admin" || st.userId === userId) return st;
  const crew = await db()
    .select({ id: stationCrew.id })
    .from(stationCrew)
    .where(
      and(eq(stationCrew.stationId, st.id), eq(stationCrew.userId, userId), isNotNull(stationCrew.acceptedAt))
    )
    .limit(1);
  return crew[0] ? st : null;
}

/** Ids of the stations this account may read — own plus accepted crew work. */
export async function accessibleStationIds(userId: string, role: string): Promise<string[]> {
  if (role === "admin") {
    return (await db().select({ id: stations.id }).from(stations)).map((row) => row.id);
  }
  const crew = await crewStationIds(userId);
  const rows = await db()
    .select({ id: stations.id })
    .from(stations)
    .where(
      crew.length > 0
        ? or(eq(stations.userId, userId), inArray(stations.id, crew))
        : eq(stations.userId, userId)
    );
  return rows.map((row) => row.id);
}

const clock = (minute: number) =>
  `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

async function stationDetail(st: typeof stations.$inferSelect): Promise<string> {
  const [np, top, shows, recent] = await Promise.all([
    getNowPlaying(st as unknown as StationRow).catch(() => null),
    topTracks(st.id, 30, 8).catch(() => []),
    stationShows(st.id).catch(() => []),
    recentTracks(st.id, 15).catch(() => []),
  ]);
  const lines = [
    `Station: ${st.name} (id ${st.id}, ${st.kind}, ${st.engine}, schedule timezone ${st.timezone || "UTC"})`,
    `Status: ${st.status}; AutoDJ: ${st.autodjEnabled ? "on" : "off"}; listeners: ${np?.listeners ?? "unknown"}; source connected: ${np?.sourceConnected ?? "unknown"}.`,
  ];
  if (np?.title) lines.push(`On air: ${np.artist ? `${np.artist} — ` : ""}${np.title}`);
  if (st.lastError) lines.push(`Last error: ${st.lastError.replace(/\s+/g, " ").slice(0, 300)}`);
  if (shows.length > 0) {
    lines.push(
      `Shows: ${shows
        .slice(0, 8)
        .map(
          (s) =>
            `${DAYS[s.dayOfWeek] ?? "?"} ${clock(s.startMinute)}–${clock(s.endMinute)} ${s.title}${
              s.djName ? ` (${s.djName})` : ""
            }`
        )
        .join("; ")}`
    );
  }
  if (top.length > 0) {
    lines.push(`Top tracks, 30 days: ${top.map((t) => `${t.artist ? `${t.artist} — ` : ""}${t.title} (${t.plays})`).join("; ")}`);
  }
  if (recent.length > 0) {
    lines.push(
      `Latest tracks: ${recent
        .map(
          (t) =>
            `${new Date(t.startedAt).toISOString().slice(5, 16).replace("T", " ")} ${
              t.artist ? `${t.artist} — ` : ""
            }${t.title}`
        )
        .join("; ")}`
    );
  } else {
    lines.push("Latest tracks: none recorded yet.");
  }
  return lines.join("\n");
}

async function listenerSeries(st: { id: string; name: string }, days: number): Promise<string> {
  const since = new Date(Date.now() - days * DAY);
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
  if (rows.length === 0) return `No listener samples for ${st.name} in the last ${days} days.`;
  return [
    `Daily listeners for ${st.name}, last ${days} days (UTC):`,
    ...rows.map((row) => `${row.day}: average ${row.average ?? 0}, peak ${row.peak ?? 0}`),
  ].join("\n");
}

async function librarySearch(userId: string, role: string, query: string): Promise<string> {
  const ids = await accessibleStationIds(userId, role);
  if (ids.length === 0) return "This account has no stations.";
  const pattern = `%${query.replace(/[%_]/g, (ch) => `\\${ch}`)}%`;
  const rows = await db()
    .select({ title: mediaFiles.title, artist: mediaFiles.artist, stationId: mediaFiles.stationId })
    .from(mediaFiles)
    .where(
      and(
        inArray(mediaFiles.stationId, ids),
        or(ilike(mediaFiles.title, pattern), ilike(mediaFiles.artist, pattern))
      )
    )
    .limit(15);
  if (rows.length === 0) return `No tracks in this account's library match "${query}".`;
  return [
    `Library matches for "${query}" (max 15):`,
    ...rows.map((row) => `${row.artist ? `${row.artist} — ` : ""}${row.title ?? "(untitled)"}`),
  ].join("\n");
}

/** Run one look-up for the account, returning text the model can read. */
export async function executeLookup(userId: string, role: string, lookup: AiLookup): Promise<string> {
  if (lookup.tool === "library_search") {
    const query = String(lookup.args.query ?? "").trim().slice(0, 80);
    if (!query) return "The library search needs a query.";
    return librarySearch(userId, role, query);
  }

  const stationId = String(lookup.args.stationId ?? "").trim();
  const st = stationId ? await stationFor(userId, role, stationId) : null;
  if (!st) return "No station with that id is available to this account.";

  if (lookup.tool === "station_detail") return stationDetail(st);
  const days = Number(lookup.args.days) === 30 ? 30 : 7;
  return listenerSeries(st, days);
}
