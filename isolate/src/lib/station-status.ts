/**
 * Per-station public status: is it on air, and how much of the month was it?
 *
 * Uptime is read from `listener_stats`, which the scheduler writes once a minute
 * for a running station whose engine answered. That makes it a real sample of
 * "was audio being served", not a promise: a row exists only when the engine
 * replied with a listener count, so gaps are exactly the minutes audio was not
 * being served. It is deliberately not derived from `health_events`, which
 * records transitions only when the process was alive to notice them.
 *
 * The badge is a self-contained SVG so a station can put "on air" on its own site
 * with one <img> and no script (src/app/api/stations/[id]/badge/route.ts).
 */
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { db } from "./db";
import { healthEvents, listenerStats } from "./schema";

export type StationUptime = {
  days: number;
  /** One-minute samples recorded in the window. */
  samples: number;
  /** Percentage of the window's minutes with an audio sample, 0–100, one decimal. */
  share: number;
  /** Highest concurrent audience in the window. */
  peak: number;
  /** Most recent audience reading, null when there is none. */
  listeners: number | null;
  /** Most recent downtime event in the window, if any. */
  lastIncident: { kind: string; detail: string; ts: Date } | null;
};

export async function stationUptime(stationId: string, days = 30): Promise<StationUptime> {
  const since = new Date(Date.now() - Math.max(1, days) * 86_400_000);
  const [totals, latest, incident] = await Promise.all([
    db()
      .select({
        samples: sql<number>`count(*)::int`,
        peak: sql<number>`coalesce(max(${listenerStats.peak}), 0)::int`,
      })
      .from(listenerStats)
      .where(and(eq(listenerStats.stationId, stationId), gte(listenerStats.ts, since))),
    db()
      .select({ listeners: listenerStats.listeners })
      .from(listenerStats)
      .where(eq(listenerStats.stationId, stationId))
      .orderBy(desc(listenerStats.ts))
      .limit(1),
    db()
      .select({ kind: healthEvents.kind, detail: healthEvents.detail, ts: healthEvents.ts })
      .from(healthEvents)
      .where(and(eq(healthEvents.stationId, stationId), gte(healthEvents.ts, since), eq(healthEvents.kind, "down")))
      .orderBy(desc(healthEvents.ts))
      .limit(1),
  ]);

  const samples = totals[0]?.samples ?? 0;
  const minutes = days * 24 * 60;
  return {
    days,
    samples,
    share: Math.min(100, Math.round((samples / minutes) * 1000) / 10),
    peak: totals[0]?.peak ?? 0,
    listeners: latest[0]?.listeners ?? null,
    lastIncident: incident[0] ?? null,
  };
}

function escapeXml(value: string): string {
  // Truncate first, escape second: slicing an escaped string can cut `&amp;` in
  // half, which is both invalid XML and a chance for the text after it to be read
  // as markup.
  return value.slice(0, 60).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Only a literal #rrggbb is accepted: the accent comes from the database and ends up in an SVG attribute. */
export function safeAccent(value: string | null | undefined): string {
  return /^#[0-9a-f]{6}$/i.test(value ?? "") ? (value as string) : "#ff6a1a";
}

/**
 * A small "● LIVE · 42 listening" badge. Width is estimated from the text so the
 * badge never clips; `live` false renders the same shape in grey. Pure, so the
 * route only has to fetch the numbers.
 */
export function statusBadgeSvg(input: {
  name?: string;
  live: boolean;
  listeners?: number | null;
  accent?: string | null;
}): string {
  const accent = input.live ? safeAccent(input.accent) : "#6b7280";
  const label = input.live
    ? typeof input.listeners === "number"
      ? `LIVE · ${input.listeners.toLocaleString("en-US")} listening`
      : "LIVE"
    : "OFF AIR";
  // Built raw and escaped once, at the point it is written into the markup:
  // escaping it here too would show "&amp;" literally to a station named "Smith & Sons".
  const text = input.name ? `${input.name} — ${label}` : label;
  // 6.6px per character at 12px is close enough for a badge and avoids measuring.
  const width = Math.max(120, Math.round(text.length * 6.6) + 48);
  const dot = input.live
    ? `<circle cx="18" cy="18" r="4" fill="${accent}"/>`
    : `<circle cx="18" cy="18" r="4" fill="none" stroke="#9ca3af" stroke-width="1.5"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="36" role="img" aria-label="${escapeXml(text)}">
  <title>${escapeXml(text)}</title>
  <rect x="0.5" y="0.5" width="${width - 1}" height="35" rx="8" fill="#111114" stroke="#2a2a31"/>
  ${dot}
  <text x="30" y="23" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif" font-size="12" font-weight="600" fill="#f4f4f5">${escapeXml(text)}</text>
</svg>`;
}
