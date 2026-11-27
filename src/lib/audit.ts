/**
 * The station audit trail.
 *
 * `station_audit` has existed since migration 0021 and is already written by the
 * schedule and recording actions, but it was only ever read back on one station
 * route. This module is the single place that writes and reads it, so the
 * operator-facing trail is complete: who changed the stream password, who
 * deleted a track, who ran an update — with a name that survives the account
 * being deleted (`actor_name` is copied, `actor_id` is SET NULL).
 *
 * Rows are keyed by station, so a host reading a support ticket sees that
 * station's history; the admin view joins the station name back on for the
 * cross-station picture.
 */
import { sql } from "drizzle-orm";
import { db } from "./db";

export type AuditEntry = {
  id: string;
  stationId: string;
  stationName: string;
  actorId: string | null;
  actorName: string;
  action: string;
  detail: string;
  createdAt: Date;
};

type Row = {
  id: string;
  stationId: string;
  stationName: string;
  actorId: string | null;
  actorName: string;
  action: string;
  detail: string;
  createdAt: Date;
};

const SELECT = sql`SELECT a.id, a.station_id AS "stationId", coalesce(s.name, 'deleted station') AS "stationName",
  a.actor_id AS "actorId", a.actor_name AS "actorName", a.action, a.detail, a.created_at AS "createdAt"
  FROM station_audit a LEFT JOIN stations s ON s.id = a.station_id`;

/** Human label for a dotted action name ("station.settings" → "Station settings"). */
export function auditLabel(action: string): string {
  const words = action.replace(/[._]/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "Change";
}

/**
 * Record one action. Best effort by design: an audit write must never be the
 * reason an operator's change fails, so callers may ignore the result — but it
 * is awaited, because a fire-and-forget insert is the one that goes missing.
 */
export async function recordAudit(input: {
  stationId: string;
  actorId: string | null;
  actorName: string;
  action: string;
  detail: string;
}): Promise<void> {
  const action = input.action.slice(0, 80);
  const detail = input.detail.replace(/\s+/g, " ").trim().slice(0, 500);
  const actorName = (input.actorName || "Unknown").slice(0, 120);
  try {
    await db().execute(
      sql`INSERT INTO station_audit (station_id, actor_id, actor_name, action, detail)
          VALUES (${input.stationId}, ${input.actorId}, ${actorName}, ${action}, ${detail})`
    );
  } catch (err) {
    console.warn("[audit] write failed:", (err as Error).message);
  }
}

/** This station's history, newest first. */
export async function listStationAudit(stationId: string, limit = 100): Promise<AuditEntry[]> {
  const result = await db().execute<Row>(
    sql`${SELECT} WHERE a.station_id = ${stationId} ORDER BY a.created_at DESC LIMIT ${Math.min(500, Math.max(1, limit))}`
  );
  return result.rows;
}

/**
 * The whole install's history, for Admin → Audit. `stationId` narrows it to one
 * station; `action` is a prefix match so "station." finds every station action.
 */
export async function listAudit(options: { stationId?: string; action?: string; limit?: number } = {}): Promise<AuditEntry[]> {
  const limit = Math.min(1000, Math.max(1, options.limit ?? 200));
  if (options.stationId && options.action) {
    const result = await db().execute<Row>(
      sql`${SELECT} WHERE a.station_id = ${options.stationId} AND a.action LIKE ${`${options.action}%`} ORDER BY a.created_at DESC LIMIT ${limit}`
    );
    return result.rows;
  }
  if (options.stationId) {
    const result = await db().execute<Row>(sql`${SELECT} WHERE a.station_id = ${options.stationId} ORDER BY a.created_at DESC LIMIT ${limit}`);
    return result.rows;
  }
  if (options.action) {
    const result = await db().execute<Row>(sql`${SELECT} WHERE a.action LIKE ${`${options.action}%`} ORDER BY a.created_at DESC LIMIT ${limit}`);
    return result.rows;
  }
  const result = await db().execute<Row>(sql`${SELECT} ORDER BY a.created_at DESC LIMIT ${limit}`);
  return result.rows;
}

/** Distinct action names seen recently, for the admin filter list. */
export async function auditActions(limit = 40): Promise<string[]> {
  const result = await db().execute<{ action: string }>(
    sql`SELECT DISTINCT action FROM station_audit ORDER BY action LIMIT ${Math.min(200, Math.max(1, limit))}`
  );
  return result.rows.map((r) => r.action);
}
