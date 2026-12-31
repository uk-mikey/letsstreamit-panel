/**
 * Time-based automations: things a station does on its own at a set minute in
 * its own IANA time zone — change the public theme for a holiday, queue a
 * playlist in the AutoDJ, or play a liner at the top of every hour.
 *
 * The matching is pure (`isAutomationDue`, `automationSlot` on top of
 * `stationClock`) and the table is its own (drizzle/0053_automations.sql), so
 * this module needs no schema.ts change and nothing else reads it except the
 * scheduler (`tickAutomations`) and the owner's Automations tab.
 *
 * A rule fires at most once per minute per rule. The run row's unique
 * (automation_id, slot) is the claim: the tick that inserts it is the one that
 * acts, so two processes — or a retried tick in the same minute — cannot queue
 * the same liner twice. A wall-clock minute that repeats when daylight saving
 * ends has the same slot and therefore runs once, which is what an operator
 * expects of "the top of the hour".
 */
import fs from "node:fs";
import path from "node:path";
import { and, asc, desc, eq, lt, sql } from "drizzle-orm";
import {
  boolean,
  index,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { db } from "./db";
import { mediaFiles, playlistItems, playlists, stations, voiceTracks } from "./schema";
import { THEMES, isThemeId, normalizeThemeConfig, serializeThemeConfig } from "./themes";
import { engineCommand, queueSnapshot } from "./radio-tools";
import { mediaDir } from "./streams";
import { isUuid } from "./studio-shared";

/* ---------------------------------------------------------------------------
 * Tables (drizzle/0053_automations.sql)
 * ------------------------------------------------------------------------ */

export const stationAutomations = pgTable(
  "station_automations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    stationId: uuid("station_id")
      .notNull()
      .references(() => stations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    kind: text("kind").notNull(), // 'theme' | 'playlist' | 'liner'
    value: text("value").notNull(),
    days: text("days").notNull().default(""), // csv of 0-6 (0 = Sunday); '' = every day
    atMinute: smallint("at_minute").notNull().default(0),
    everyHour: boolean("every_hour").notNull().default(false),
    atHour: smallint("at_hour"),
    fromMonthDay: text("from_month_day"), // 'MM-DD'
    toMonthDay: text("to_month_day"),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
  },
  (t) => [index("station_automations_station_idx").on(t.stationId)]
);

export const stationAutomationRuns = pgTable(
  "station_automation_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    automationId: uuid("automation_id")
      .notNull()
      .references(() => stationAutomations.id, { onDelete: "cascade" }),
    stationId: uuid("station_id")
      .notNull()
      .references(() => stations.id, { onDelete: "cascade" }),
    slot: text("slot").notNull(),
    ranAt: timestamp("ran_at", { withTimezone: true })
      .notNull()
      .default(sql`now()`),
    ok: boolean("ok").notNull().default(true),
    detail: text("detail").notNull().default(""),
  },
  (t) => [
    uniqueIndex("station_automation_runs_slot_uq").on(t.automationId, t.slot),
    index("station_automation_runs_station_idx").on(t.stationId, t.ranAt),
  ]
);

export type AutomationRow = typeof stationAutomations.$inferSelect;
export type AutomationRunRow = typeof stationAutomationRuns.$inferSelect;

/* ---------------------------------------------------------------------------
 * Pure matching (no database, no clock of its own)
 * ------------------------------------------------------------------------ */

export const AUTOMATION_KINDS = ["theme", "playlist", "liner"] as const;
export type AutomationKind = (typeof AUTOMATION_KINDS)[number];

export const MAX_AUTOMATIONS = 50;
/** Run history kept for the Automations tab; older rows are pruned on the tick. */
export const RUN_RETENTION_DAYS = 90;
/** The AutoDJ priority queue cap (see the tools route's "push" action). */
const MAX_QUEUE = 50;

/** The fields a due check reads. A table row satisfies it structurally. */
export type AutomationTiming = {
  days: string;
  atMinute: number;
  everyHour: boolean;
  atHour: number | null;
  fromMonthDay: string | null;
  toMonthDay: string | null;
  enabled: boolean;
};

/** A wall-clock reading of one instant in a station's IANA time zone. */
export type StationClock = {
  /** 0 = Sunday … 6 = Saturday. */
  dow: number;
  hour: number;
  minute: number;
  /** 'MM-DD' of the station's local date. */
  monthDay: string;
  /** 'YYYY-MM-DD' of the station's local date. */
  dateKey: string;
};

export function validTimezone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

/**
 * Read `now` as a wall clock in `timeZone`. An unknown zone falls back to UTC
 * instead of throwing on every tick — a bad zone is a rule that fires at UTC,
 * not a station whose whole automations loop dies.
 */
export function stationClock(now: Date, timeZone: string): StationClock {
  const zone = timeZone && validTimezone(timeZone) ? timeZone : "UTC";
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? "0");
  const year = part("year");
  const month = part("month");
  const day = part("day");
  const hour = part("hour") % 24; // some engines print midnight as "24"
  const minute = part("minute");
  const dateKey = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return {
    dow: new Date(Date.UTC(year, month - 1, day)).getUTCDay(),
    hour,
    minute,
    monthDay: dateKey.slice(5),
    dateKey,
  };
}

/** True when `dow` is allowed. An empty list (or '*') means every day. */
export function daysAllowed(days: string, dow: number): boolean {
  const raw = (days || "").trim();
  if (!raw || raw === "*") return true;
  return raw
    .split(",")
    .map((v) => Number(v.trim()))
    .some((n) => n === dow);
}

/** 'MM-DD' with a real month and day number (01-01 … 12-31). */
export function validMonthDay(value: unknown): value is string {
  if (typeof value !== "string") return false;
  return /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(value.trim());
}

/**
 * Whether a station-local date falls in the optional window. A start after the
 * end wraps the new year (12-01 to 01-01 is December plus New Year's Day).
 */
export function monthDayInRange(
  monthDay: string,
  from: string | null,
  to: string | null
): boolean {
  const start = validMonthDay(from) ? from.trim() : null;
  const end = validMonthDay(to) ? to.trim() : null;
  if (start && end) {
    return start <= end
      ? monthDay >= start && monthDay <= end
      : monthDay >= start || monthDay <= end;
  }
  if (start) return monthDay >= start;
  if (end) return monthDay <= end;
  return true;
}

/** True when the rule should run at `now` (its station-local minute matches). */
export function isAutomationDue(
  rule: AutomationTiming,
  now: Date,
  timeZone: string
): boolean {
  if (!rule.enabled) return false;
  const clock = stationClock(now, timeZone);
  if (!daysAllowed(rule.days, clock.dow)) return false;
  if (!monthDayInRange(clock.monthDay, rule.fromMonthDay, rule.toMonthDay)) return false;
  if (rule.everyHour) return clock.minute === rule.atMinute;
  return clock.hour === rule.atHour && clock.minute === rule.atMinute;
}

/**
 * The key of the minute the rule fires in, in the station's own wall clock —
 * e.g. '2026-12-31T18:00'. One slot per rule per minute, whatever the UTC
 * offset does.
 */
export function automationSlot(
  _rule: AutomationTiming,
  now: Date,
  timeZone: string
): string {
  const clock = stationClock(now, timeZone);
  return `${clock.dateKey}T${String(clock.hour).padStart(2, "0")}:${String(clock.minute).padStart(2, "0")}`;
}

/* ---------------------------------------------------------------------------
 * Validation of what an owner submits
 * ------------------------------------------------------------------------ */

export type AutomationInput = {
  name: string;
  kind: AutomationKind;
  value: string;
  /** Weekdays 0-6 (0 = Sunday). Empty = every day. */
  days: number[];
  atMinute: number;
  everyHour: boolean;
  atHour: number | null;
  fromMonthDay: string | null;
  toMonthDay: string | null;
};

export type ParseResult =
  | { ok: true; input: AutomationInput }
  | { ok: false; error: string };

function wholeNumber(value: unknown, min: number, max: number): number | null {
  if (typeof value === "number" && Number.isInteger(value) && value >= min && value <= max) {
    return value;
  }
  return null;
}

/** Validate one submitted rule. DB-dependent checks are in `valueProblem`. */
export function parseAutomationInput(raw: unknown): ParseResult {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "Invalid rule." };
  }
  const body = raw as Record<string, unknown>;

  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 80) {
    return { ok: false, error: "Name must be 1-80 characters." };
  }

  const kind = body.kind;
  if (typeof kind !== "string" || !(AUTOMATION_KINDS as readonly string[]).includes(kind)) {
    return { ok: false, error: "Choose an action: change the theme, queue a playlist or play a liner." };
  }

  const value = typeof body.value === "string" ? body.value.trim() : "";
  if (!value) {
    return { ok: false, error: "Choose what the rule acts on." };
  }

  const daysRaw = body.days;
  const days: number[] = [];
  if (Array.isArray(daysRaw)) {
    for (const d of daysRaw) {
      const day = wholeNumber(d, 0, 6);
      if (day === null) return { ok: false, error: "Weekdays must be 0-6 (0 = Sunday)." };
      if (!days.includes(day)) days.push(day);
    }
  } else if (typeof daysRaw === "string" && daysRaw.trim() !== "" && daysRaw.trim() !== "*") {
    for (const part of daysRaw.split(",")) {
      const day = wholeNumber(Number(part.trim()), 0, 6);
      if (day === null) return { ok: false, error: "Weekdays must be 0-6 (0 = Sunday)." };
      if (!days.includes(day)) days.push(day);
    }
  }
  days.sort((a, b) => a - b);

  const atMinute = wholeNumber(body.atMinute, 0, 59);
  if (atMinute === null) return { ok: false, error: "Minute must be 0-59." };

  const everyHour = body.everyHour === true;
  let atHour: number | null = null;
  if (!everyHour) {
    atHour = wholeNumber(body.atHour, 0, 23);
    if (atHour === null) return { ok: false, error: "Hour must be 0-23, or choose 'every hour'." };
  }

  const fromRaw = typeof body.fromMonthDay === "string" ? body.fromMonthDay.trim() : "";
  const toRaw = typeof body.toMonthDay === "string" ? body.toMonthDay.trim() : "";
  if ((fromRaw === "") !== (toRaw === "")) {
    return { ok: false, error: "A date range needs both a start and an end, or leave both empty." };
  }
  if (fromRaw && !validMonthDay(fromRaw)) {
    return { ok: false, error: "Start date must be MM-DD, like 12-01." };
  }
  if (toRaw && !validMonthDay(toRaw)) {
    return { ok: false, error: "End date must be MM-DD, like 01-01." };
  }

  return {
    ok: true,
    input: {
      name,
      kind: kind as AutomationKind,
      value,
      days,
      atMinute,
      everyHour,
      atHour,
      fromMonthDay: fromRaw || null,
      toMonthDay: toRaw || null,
    },
  };
}

/** Why `value` cannot be used for this station, or null when it can. */
async function valueProblem(
  stationId: string,
  kind: AutomationKind,
  value: string
): Promise<string | null> {
  if (kind === "theme") {
    return isThemeId(value) ? null : "Choose a theme from the list.";
  }
  if (kind === "playlist") {
    if (!isUuid(value)) return "Choose a playlist of this station.";
    const [p] = await db()
      .select({ id: playlists.id })
      .from(playlists)
      .where(and(eq(playlists.id, value), eq(playlists.stationId, stationId)))
      .limit(1);
    return p ? null : "Choose a playlist of this station.";
  }
  if (kind === "liner") {
    if (!isUuid(value)) return "Choose a liner of this station.";
    const [v] = await db()
      .select({ id: voiceTracks.id })
      .from(voiceTracks)
      .where(and(eq(voiceTracks.id, value), eq(voiceTracks.stationId, stationId)))
      .limit(1);
    return v ? null : "Choose a liner of this station.";
  }
  return "Choose an action: change the theme, queue a playlist or play a liner.";
}

function toRow(input: AutomationInput) {
  return {
    name: input.name,
    kind: input.kind,
    value: input.value,
    days: input.days.join(","),
    atMinute: input.atMinute,
    everyHour: input.everyHour,
    atHour: input.everyHour ? null : input.atHour,
    fromMonthDay: input.fromMonthDay,
    toMonthDay: input.toMonthDay,
  };
}

/* ---------------------------------------------------------------------------
 * CRUD (station-scoped)
 * ------------------------------------------------------------------------ */

export type CrudResult = { ok: true; row: AutomationRow } | { ok: false; error: string };

export async function listAutomations(stationId: string): Promise<AutomationRow[]> {
  return db()
    .select()
    .from(stationAutomations)
    .where(eq(stationAutomations.stationId, stationId))
    .orderBy(asc(stationAutomations.createdAt));
}

/** Newest runs first, with the rule name so a deleted rule's history is gone too. */
export async function recentAutomationRuns(
  stationId: string,
  limit = 20
): Promise<(AutomationRunRow & { name: string })[]> {
  const rows = await db()
    .select({ run: stationAutomationRuns, name: stationAutomations.name })
    .from(stationAutomationRuns)
    .innerJoin(stationAutomations, eq(stationAutomations.id, stationAutomationRuns.automationId))
    .where(eq(stationAutomationRuns.stationId, stationId))
    .orderBy(desc(stationAutomationRuns.ranAt))
    .limit(Math.min(100, Math.max(1, limit)));
  return rows.map((r) => ({ ...r.run, name: r.name }));
}

export async function createAutomation(stationId: string, raw: unknown): Promise<CrudResult> {
  const parsed = parseAutomationInput(raw);
  if (!parsed.ok) return parsed;
  const problem = await valueProblem(stationId, parsed.input.kind, parsed.input.value);
  if (problem) return { ok: false, error: problem };
  const existing = await db()
    .select({ id: stationAutomations.id })
    .from(stationAutomations)
    .where(eq(stationAutomations.stationId, stationId));
  if (existing.length >= MAX_AUTOMATIONS) {
    return { ok: false, error: `A station can have at most ${MAX_AUTOMATIONS} automation rules.` };
  }
  const [row] = await db()
    .insert(stationAutomations)
    .values({ stationId, ...toRow(parsed.input) })
    .returning();
  return { ok: true, row };
}

export async function updateAutomation(
  stationId: string,
  id: string,
  raw: unknown
): Promise<CrudResult> {
  if (!isUuid(id)) return { ok: false, error: "Rule not found." };
  const parsed = parseAutomationInput(raw);
  if (!parsed.ok) return parsed;
  const problem = await valueProblem(stationId, parsed.input.kind, parsed.input.value);
  if (problem) return { ok: false, error: problem };
  const [row] = await db()
    .update(stationAutomations)
    .set({ ...toRow(parsed.input), updatedAt: new Date() })
    .where(and(eq(stationAutomations.id, id), eq(stationAutomations.stationId, stationId)))
    .returning();
  return row ? { ok: true, row } : { ok: false, error: "Rule not found." };
}

export async function setAutomationEnabled(
  stationId: string,
  id: string,
  enabled: boolean
): Promise<boolean> {
  if (!isUuid(id)) return false;
  const [row] = await db()
    .update(stationAutomations)
    .set({ enabled, updatedAt: new Date() })
    .where(and(eq(stationAutomations.id, id), eq(stationAutomations.stationId, stationId)))
    .returning({ id: stationAutomations.id });
  return Boolean(row);
}

export async function deleteAutomation(stationId: string, id: string): Promise<boolean> {
  if (!isUuid(id)) return false;
  const [row] = await db()
    .delete(stationAutomations)
    .where(and(eq(stationAutomations.id, id), eq(stationAutomations.stationId, stationId)))
    .returning({ id: stationAutomations.id });
  return Boolean(row);
}

/* ---------------------------------------------------------------------------
 * Actions and the scheduler tick
 * ------------------------------------------------------------------------ */

type RunResult = { ok: boolean; detail: string };

/**
 * Push one library file into the AutoDJ's priority queue — the same call the
 * Overview queue's "play now" makes. The path is re-checked against the
 * station media root so a mistyped library row can never hand Liquidsoap a
 * file outside it.
 */
async function pushTrack(stationId: string, filePath: string): Promise<void> {
  const root = await fs.promises.realpath(mediaDir(stationId));
  const target = await fs.promises.realpath(filePath);
  if (!target.startsWith(root + path.sep) || /[\r\n]/.test(target)) {
    throw new Error("The media file is outside the station library.");
  }
  const result = await engineCommand(stationId, `panel.push ${target}`);
  if (!/^\d+$/.test(result)) throw new Error(result || "The AutoDJ refused the track.");
}

async function runAutomation(
  rule: AutomationRow,
  st: { id: string }
): Promise<RunResult> {
  const value = rule.value;

  if (rule.kind === "theme") {
    if (!isThemeId(value)) return { ok: false, detail: "The chosen theme no longer exists." };
    const theme = THEMES.find((t) => t.id === value);
    await db()
      .update(stations)
      .set({ theme: serializeThemeConfig(normalizeThemeConfig({ id: value })) })
      .where(eq(stations.id, st.id));
    return { ok: true, detail: `Public theme changed to ${theme?.name ?? value}.` };
  }

  if (rule.kind === "playlist") {
    if (!isUuid(value)) return { ok: false, detail: "The chosen playlist no longer exists." };
    const [pls] = await db()
      .select()
      .from(playlists)
      .where(and(eq(playlists.id, value), eq(playlists.stationId, st.id)))
      .limit(1);
    if (!pls) return { ok: false, detail: "The chosen playlist no longer exists." };
    const items = await db()
      .select({ media: mediaFiles })
      .from(playlistItems)
      .innerJoin(mediaFiles, eq(mediaFiles.id, playlistItems.mediaId))
      .where(eq(playlistItems.playlistId, pls.id))
      .orderBy(asc(playlistItems.position));
    if (items.length === 0) return { ok: false, detail: `Playlist "${pls.name}" is empty.` };
    // queueSnapshot throws when AutoDJ is not running — that error is the
    // run's failure detail ("AutoDJ controls unavailable…"), not a crash.
    const already = (await queueSnapshot(st.id)).length;
    let pushed = 0;
    for (const item of items) {
      if (already + pushed >= MAX_QUEUE) break;
      await pushTrack(st.id, item.media.path);
      pushed++;
    }
    if (pushed === 0) {
      return { ok: false, detail: `The priority queue is full (${MAX_QUEUE} tracks).` };
    }
    const left = items.length - pushed;
    return {
      ok: true,
      detail: `Queued ${pushed} track${pushed === 1 ? "" : "s"} from "${pls.name}"${
        left > 0 ? ` (queue limit reached; ${left} left out)` : ""
      }.`,
    };
  }

  if (rule.kind === "liner") {
    if (!isUuid(value)) return { ok: false, detail: "The chosen liner no longer exists." };
    const [vt] = await db()
      .select()
      .from(voiceTracks)
      .where(and(eq(voiceTracks.id, value), eq(voiceTracks.stationId, st.id)))
      .limit(1);
    if (!vt) return { ok: false, detail: "The chosen liner no longer exists." };
    const [media] = await db()
      .select()
      .from(mediaFiles)
      .where(and(eq(mediaFiles.id, vt.mediaId), eq(mediaFiles.stationId, st.id)))
      .limit(1);
    if (!media) return { ok: false, detail: "The liner audio file is missing from the library." };
    const already = (await queueSnapshot(st.id)).length;
    if (already >= MAX_QUEUE) {
      return { ok: false, detail: `The priority queue is full (${MAX_QUEUE} tracks).` };
    }
    await pushTrack(st.id, media.path);
    return { ok: true, detail: `Played liner "${vt.title || media.title || "liner"}".` };
  }

  return { ok: false, detail: "Unknown automation action." };
}

/**
 * Run every due rule once for the current minute. Called by the scheduler on
 * each tick; safe to call twice in the same minute (the run row claims the
 * slot). Never throws: one bad rule is recorded as a failed run and the rest
 * still run.
 */
export async function tickAutomations(now: Date = new Date()): Promise<void> {
  try {
    // History is for the tab, not for the archive: drop rows past retention.
    const cutoff = new Date(now.getTime() - RUN_RETENTION_DAYS * 86_400_000);
    await db()
      .delete(stationAutomationRuns)
      .where(lt(stationAutomationRuns.ranAt, cutoff))
      .catch(() => {});

    const rows = await db()
      .select({
        rule: stationAutomations,
        timezone: stations.timezone,
      })
      .from(stationAutomations)
      .innerJoin(stations, eq(stations.id, stationAutomations.stationId))
      .where(eq(stationAutomations.enabled, true));

    for (const { rule, timezone } of rows) {
      const tz = timezone || "UTC";
      try {
        if (!isAutomationDue(rule, now, tz)) continue;
        const slot = automationSlot(rule, now, tz);
        const claimed = await db()
          .insert(stationAutomationRuns)
          .values({
            automationId: rule.id,
            stationId: rule.stationId,
            slot,
            ok: false,
            detail: "Running…",
          })
          .onConflictDoNothing({
            target: [stationAutomationRuns.automationId, stationAutomationRuns.slot],
          })
          .returning({ id: stationAutomationRuns.id });
        const runId = claimed[0]?.id;
        if (!runId) continue; // this minute's slot was already claimed

        let result: RunResult;
        try {
          result = await runAutomation(rule, { id: rule.stationId });
        } catch (err) {
          result = {
            ok: false,
            detail: (err as Error).message.slice(0, 300) || "The action failed.",
          };
        }
        await db()
          .update(stationAutomationRuns)
          .set({ ok: result.ok, detail: result.detail.slice(0, 300), ranAt: new Date() })
          .where(eq(stationAutomationRuns.id, runId));
      } catch (err) {
        console.error(`[automations] rule ${rule.id} failed:`, (err as Error).message);
      }
    }
  } catch (err) {
    console.error("[automations] tick failed:", (err as Error).message);
  }
}
