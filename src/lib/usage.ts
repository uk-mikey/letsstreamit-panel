/**
 * Listener-hours and estimated transfer, per station per day.
 *
 * `listener_stats` is a snapshot table: the scheduler samples listeners once a
 * minute and writes a row. That answers "how many are listening now" and nothing
 * about capacity — an operator asking "will this box hold 500 listeners at 128
 * kbps" or "which station is eating my uplink" had no number to read, and a
 * reseller billing on transfer had none either.
 *
 * Integrating the same sample over time is the whole idea: seconds of listening
 * per day, and those seconds multiplied by the station's bitrate to estimate the
 * bytes it pushed. It is derived data — one row per station per day, rebuildable
 * from the snapshots — so a wrong estimate can never corrupt the stream itself.
 *
 * The arithmetic is pure and lives here so it can be checked without a database
 * (scripts/verify-usage.ts); the two functions below it are the only ones that
 * touch Postgres.
 */
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { db } from "./db";
import { stationUsage } from "./schema";

/** One sample's contribution to the day's totals. */
export type UsageSample = { listenerSeconds: number; bytes: number; peak: number };

/** A day's row as the CSV export and the card read it. */
export type UsageRow = {
  day: string;
  listenerSeconds: number;
  bytes: number;
  peak: number;
};

/** How far back the card and the export look by default. */
export const USAGE_WINDOW_DAYS = 30;

/**
 * What one scheduler sample adds: `listeners` people for `seconds` seconds.
 *
 * Bytes are an estimate by construction — a listener may drop mid-sample, a
 * player may buffer ahead, and the encoder's real rate differs from its nominal
 * bitrate by a few percent. `bitrateKbps` of 0 means "no usable bitrate" (a
 * video station, whose ingest does not report one), in which case the seconds
 * are still counted and no bytes are claimed.
 */
export function usageSample(listeners: number, seconds: number, bitrateKbps: number): UsageSample {
  const people = Number.isFinite(listeners) && listeners > 0 ? Math.floor(listeners) : 0;
  const span = Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 3600) : 0;
  const kbps = Number.isFinite(bitrateKbps) && bitrateKbps > 0 ? bitrateKbps : 0;
  return {
    listenerSeconds: people * span,
    // kbit/s → bytes/s is ×1000/8; rounded so a bigint column stays exact.
    bytes: kbps === 0 ? 0 : Math.round((people * span * kbps * 1000) / 8),
    peak: people,
  };
}

/** The UTC day a sample belongs to, as `YYYY-MM-DD`. */
export function usageDay(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** `days` before `now`, as the earliest day a window includes. */
export function usageSince(now: Date = new Date(), days: number = USAGE_WINDOW_DAYS): string {
  // A window of `days` includes today, so it starts `days - 1` days back: one day
  // means today alone, and the month means 30 rows rather than 30 rows plus today.
  const back = Math.max(0, Math.floor(days) - 1);
  const from = new Date(now.getTime() - back * 86_400_000);
  return from.toISOString().slice(0, 10);
}

/** Sum a station's rows into the three numbers a card shows. */
export function usageTotals(rows: UsageRow[]): { listenerSeconds: number; bytes: number; peak: number } {
  let listenerSeconds = 0;
  let bytes = 0;
  let peak = 0;
  for (const row of rows) {
    listenerSeconds += Number(row.listenerSeconds) || 0;
    bytes += Number(row.bytes) || 0;
    peak = Math.max(peak, Number(row.peak) || 0);
  }
  return { listenerSeconds, bytes, peak };
}

/** Listener-seconds as hours, one decimal place — "12.4 h". */
export function formatListenerHours(seconds: number): string {
  const hours = (Number(seconds) || 0) / 3600;
  if (hours < 0.05) return "0 h";
  return `${hours >= 100 ? Math.round(hours) : hours.toFixed(1)} h`;
}

/** Bytes as GB (decimal, what a bandwidth bill uses), one decimal place. */
export function formatBytes(bytes: number): string {
  const value = Number(bytes) || 0;
  if (value <= 0) return "—";
  const gb = value / 1_000_000_000;
  if (gb < 0.05) return `${(value / 1_000_000).toFixed(1)} MB`;
  return `${gb >= 100 ? Math.round(gb) : gb.toFixed(1)} GB`;
}

/**
 * The CSV an operator hands to a host or a reseller's billing system.
 *
 * Decimal units (GB = 10⁹ bytes) because that is what bandwidth is sold in, and
 * the raw byte count beside it so nothing depends on this rounding. Header row
 * always present, so an empty station still produces a valid file.
 */
export function usageCsv(rows: UsageRow[]): string {
  const lines = ["day,listener_hours,peak_listeners,estimated_transfer_gb,estimated_bytes"];
  for (const row of rows) {
    const seconds = Number(row.listenerSeconds) || 0;
    const bytes = Number(row.bytes) || 0;
    lines.push(
      [
        row.day,
        (seconds / 3600).toFixed(2),
        String(Math.max(0, Math.floor(Number(row.peak) || 0))),
        (bytes / 1_000_000_000).toFixed(3),
        String(Math.max(0, Math.round(bytes))),
      ].join(",")
    );
  }
  return `${lines.join("\n")}\n`;
}

/**
 * Add one scheduler sample to the station's row for `day`.
 *
 * An upsert rather than a read-then-write: two ticks from different panel
 * processes must not lose each other's seconds, and `GREATEST` keeps the day's
 * peak monotonic. Never throws — usage is reporting, and a failed report must not
 * take a scheduler tick down with it.
 */
export async function recordUsage(
  stationId: string,
  sample: UsageSample,
  day: string = usageDay()
): Promise<void> {
  if (sample.listenerSeconds <= 0 && sample.bytes <= 0 && sample.peak <= 0) return;
  try {
    await db()
      .insert(stationUsage)
      .values({
        stationId,
        day,
        listenerSeconds: sample.listenerSeconds,
        bytes: sample.bytes,
        peak: sample.peak,
      })
      .onConflictDoUpdate({
        target: [stationUsage.stationId, stationUsage.day],
        set: {
          listenerSeconds: sql`${stationUsage.listenerSeconds} + ${sample.listenerSeconds}`,
          bytes: sql`${stationUsage.bytes} + ${sample.bytes}`,
          peak: sql`GREATEST(${stationUsage.peak}, ${sample.peak})`,
          updatedAt: sql`now()`,
        },
      });
  } catch {
    // A missing table (an install that has not migrated) or a busy database is
    // not a reason to fail the tick that also refreshes rotation and webhooks.
  }
}

/** One station's rows, newest first, for the card and the CSV. */
export async function usageRows(
  stationId: string,
  days: number = USAGE_WINDOW_DAYS
): Promise<UsageRow[]> {
  try {
    const rows = await db()
      .select({
        day: stationUsage.day,
        listenerSeconds: stationUsage.listenerSeconds,
        bytes: stationUsage.bytes,
        peak: stationUsage.peak,
      })
      .from(stationUsage)
      .where(and(eq(stationUsage.stationId, stationId), gte(stationUsage.day, usageSince(new Date(), days))))
      .orderBy(desc(stationUsage.day))
      .limit(Math.max(1, days));
    return rows.map((row) => ({
      day: String(row.day),
      listenerSeconds: Number(row.listenerSeconds) || 0,
      bytes: Number(row.bytes) || 0,
      peak: Number(row.peak) || 0,
    }));
  } catch {
    return [];
  }
}

/** Every station's transfer for one day, for an admin capacity view. */
export async function usageForDay(day: string = usageDay()): Promise<Array<{ stationId: string; bytes: number; listenerSeconds: number }>> {
  try {
    const rows = await db()
      .select({
        stationId: stationUsage.stationId,
        bytes: stationUsage.bytes,
        listenerSeconds: stationUsage.listenerSeconds,
      })
      .from(stationUsage)
      .where(eq(stationUsage.day, day));
    return rows.map((row) => ({
      stationId: row.stationId,
      bytes: Number(row.bytes) || 0,
      listenerSeconds: Number(row.listenerSeconds) || 0,
    }));
  } catch {
    return [];
  }
}
