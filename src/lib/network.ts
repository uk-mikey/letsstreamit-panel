/**
 * Network view — one picture for an operator who runs more than one station.
 *
 * Every number here is already on a station's own page; what was missing is the
 * sum. An owner with four stations currently opens four tabs to answer "are we on
 * air, how full is the disk, did the tips come in". This aggregates the same
 * tables (listener_stats, media_files, tips, memberships) in one pass, and can
 * copy a schedule or a rotation from a station that works to the ones that should
 * match it — the other half of running a network, which until now meant
 * re-entering the same seven shows three times.
 *
 * Access is decided by the caller (src/app/api/network/apply/route.ts uses the
 * same ownership check as the station pages); this module only reads what it is
 * given.
 */
import { and, eq, gte, inArray, isNotNull, sql } from "drizzle-orm";
import { db } from "./db";
import {
  listenerStats,
  mediaFiles,
  memberships,
  playlists,
  rotationRules,
  shows,
  stationCrew,
  stations,
  tips,
} from "./schema";

export type NetworkStation = {
  id: string;
  name: string;
  slug: string | null;
  status: string;
  kind: string;
  role: "owner" | "crew";
  listeners: number | null;
  peak24h: number;
  mediaCount: number;
  storageBytes: number;
  tipsCents30d: number;
  members: number;
  lastError: string | null;
};

export type NetworkOverview = {
  stations: NetworkStation[];
  totals: {
    stations: number;
    onAir: number;
    listeners: number;
    peak24h: number;
    mediaCount: number;
    storageBytes: number;
    tipsCents30d: number;
    members: number;
  };
};

/** Stations this account owns, plus the ones it is accepted crew on. */
export async function accessibleStations(userId: string): Promise<(typeof stations.$inferSelect & { role: "owner" | "crew" })[]> {
  const owned = await db().select().from(stations).where(eq(stations.userId, userId));
  const crewRows = await db()
    .select({ stationId: stationCrew.stationId })
    .from(stationCrew)
    .where(and(eq(stationCrew.userId, userId), isNotNull(stationCrew.acceptedAt)));
  const ownedIds = new Set(owned.map((s) => s.id));
  const crewIds = crewRows.map((c) => c.stationId).filter((id) => !ownedIds.has(id));
  const crewStations = crewIds.length === 0 ? [] : await db().select().from(stations).where(inArray(stations.id, crewIds));
  return [
    ...owned.map((s) => ({ ...s, role: "owner" as const })),
    ...crewStations.map((s) => ({ ...s, role: "crew" as const })),
  ];
}

export async function networkOverview(userId: string): Promise<NetworkOverview> {
  const list = await accessibleStations(userId);
  if (list.length === 0) {
    return {
      stations: [],
      totals: { stations: 0, onAir: 0, listeners: 0, peak24h: 0, mediaCount: 0, storageBytes: 0, tipsCents30d: 0, members: 0 },
    };
  }
  const ids = list.map((s) => s.id);
  const since = new Date(Date.now() - 30 * 86_400_000);
  const dayAgo = new Date(Date.now() - 86_400_000);

  const [latest, peaks, media, tipRows, memberRows] = await Promise.all([
    db()
      .select({
        stationId: listenerStats.stationId,
        listeners: sql<number>`(array_agg(${listenerStats.listeners} ORDER BY ${listenerStats.ts} DESC))[1]::int`,
      })
      .from(listenerStats)
      .where(inArray(listenerStats.stationId, ids))
      .groupBy(listenerStats.stationId),
    db()
      .select({ stationId: listenerStats.stationId, peak: sql<number>`coalesce(max(${listenerStats.listeners}), 0)::int` })
      .from(listenerStats)
      .where(and(inArray(listenerStats.stationId, ids), gte(listenerStats.ts, dayAgo)))
      .groupBy(listenerStats.stationId),
    db()
      .select({
        stationId: mediaFiles.stationId,
        count: sql<number>`count(*)::int`,
        bytes: sql<number>`coalesce(sum(${mediaFiles.sizeBytes}), 0)::bigint`,
      })
      .from(mediaFiles)
      .where(inArray(mediaFiles.stationId, ids))
      .groupBy(mediaFiles.stationId),
    db()
      .select({ stationId: tips.stationId, cents: sql<number>`coalesce(sum(${tips.amountCents}), 0)::int` })
      .from(tips)
      .where(and(inArray(tips.stationId, ids), eq(tips.status, "paid"), gte(tips.createdAt, since)))
      .groupBy(tips.stationId),
    db()
      .select({ stationId: memberships.stationId, count: sql<number>`count(*)::int` })
      .from(memberships)
      .where(and(inArray(memberships.stationId, ids), eq(memberships.status, "active")))
      .groupBy(memberships.stationId),
  ]);

  const by = <T extends { stationId: string }>(rows: T[]) => new Map(rows.map((r) => [r.stationId, r]));
  const latestBy = by(latest);
  const peakBy = by(peaks);
  const mediaBy = by(media);
  const tipsBy = by(tipRows);
  const membersBy = by(memberRows);

  const rows: NetworkStation[] = list
    .map((s) => ({
      id: s.id,
      name: s.name,
      slug: s.slug,
      status: s.status,
      kind: s.kind,
      role: s.role,
      listeners: latestBy.get(s.id)?.listeners ?? null,
      peak24h: peakBy.get(s.id)?.peak ?? 0,
      mediaCount: mediaBy.get(s.id)?.count ?? 0,
      storageBytes: Number(mediaBy.get(s.id)?.bytes ?? 0),
      tipsCents30d: tipsBy.get(s.id)?.cents ?? 0,
      members: membersBy.get(s.id)?.count ?? 0,
      lastError: s.lastError,
    }))
    .sort((a, b) => (b.listeners ?? 0) - (a.listeners ?? 0) || a.name.localeCompare(b.name));

  const sum = (pick: (s: NetworkStation) => number) => rows.reduce((acc, s) => acc + pick(s), 0);
  return {
    stations: rows,
    totals: {
      stations: rows.length,
      onAir: rows.filter((s) => s.status === "running").length,
      listeners: sum((s) => s.listeners ?? 0),
      peak24h: sum((s) => s.peak24h),
      mediaCount: sum((s) => s.mediaCount),
      storageBytes: sum((s) => s.storageBytes),
      tipsCents30d: sum((s) => s.tipsCents30d),
      members: sum((s) => s.members),
    },
  };
}

export type TemplateKind = "schedule" | "rotation";

export type ApplyResult = { stationId: string; stationName: string; copied: number; skipped: number };

/**
 * Copy this station's weekly schedule or rotation rules onto the given stations.
 *
 * The source station is the template: its rows are read once and written to each
 * target, replacing what the target had for that kind. A rotation rule that
 * points at a playlist is only copied when the target has a playlist with the
 * same name — otherwise the rule would point at nothing and the AutoDJ would go
 * quiet, which is worse than not copying it.
 */
export async function applyTemplate(
  sourceId: string,
  targetIds: string[],
  kind: TemplateKind
): Promise<ApplyResult[]> {
  const targets = await db().select().from(stations).where(inArray(stations.id, targetIds));
  const results: ApplyResult[] = [];
  if (kind === "schedule") {
    const source = await db().select().from(shows).where(eq(shows.stationId, sourceId));
    for (const target of targets) {
      // One transaction per target: a network add must not leave a station with
      // half a schedule because the fourth insert failed.
      await db().transaction(async (tx) => {
        await tx.delete(shows).where(eq(shows.stationId, target.id));
        for (const show of source) {
          await tx.insert(shows).values({
            stationId: target.id,
            userId: null,
            title: show.title,
            description: show.description,
            dayOfWeek: show.dayOfWeek,
            startMinute: show.startMinute,
            endMinute: show.endMinute,
          });
        }
      });
      results.push({ stationId: target.id, stationName: target.name, copied: source.length, skipped: 0 });
    }
    return results;
  }

  const sourceRules = await db().select().from(rotationRules).where(eq(rotationRules.stationId, sourceId));
  const sourcePlaylists = await db().select().from(playlists).where(eq(playlists.stationId, sourceId));
  for (const target of targets) {
    const targetPlaylists = await db().select().from(playlists).where(eq(playlists.stationId, target.id));
    const byName = new Map(targetPlaylists.map((p) => [p.name.trim().toLowerCase(), p.id]));
    let copied = 0;
    let skipped = 0;
    const planned = sourceRules.map((rule) => {
      let playlistId: string | null = null;
      if (rule.playlistId) {
        const sourceName = sourcePlaylists.find((p) => p.id === rule.playlistId)?.name.trim().toLowerCase();
        playlistId = sourceName ? byName.get(sourceName) ?? null : null;
        if (!playlistId) {
          skipped += 1;
          return null;
        }
      }
      copied += 1;
      return {
        stationId: target.id,
        playlistId,
        weight: rule.weight,
        startMinute: rule.startMinute,
        endMinute: rule.endMinute,
        alwaysOn: rule.alwaysOn,
        queueWhole: rule.queueWhole,
        mode: rule.mode,
        harmonicFlow: rule.harmonicFlow,
        excludeStartMinute: rule.excludeStartMinute,
        excludeEndMinute: rule.excludeEndMinute,
      };
    });
    // Nothing copied out of a non-empty template means nothing matched (usually a
    // playlist name the target does not have). Replacing its rules with an empty
    // set would leave that station playing nothing, so its own rules stay and the
    // result says how many were skipped.
    if (sourceRules.length > 0 && copied === 0) {
      results.push({ stationId: target.id, stationName: target.name, copied: 0, skipped: sourceRules.length });
      continue;
    }
    await db().transaction(async (tx) => {
      await tx.delete(rotationRules).where(eq(rotationRules.stationId, target.id));
      for (const values of planned) {
        if (values) await tx.insert(rotationRules).values(values);
      }
    });
    results.push({ stationId: target.id, stationName: target.name, copied, skipped });
  }
  return results;
}
