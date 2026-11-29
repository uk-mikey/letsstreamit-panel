/**
 * Sponsorship campaigns — which spot may air, and has it had its ration?
 *
 * `spots` already carried what made a jingle air: an enabled flag and an
 * interval. That is enough for a station's own stingers and useless for selling
 * inventory, because a sponsor buys a *flight*: "20 plays a week, drive time
 * only, 1–30 November". This module answers the one question the rotation engine
 * asks every tick — is any spot due right now, and if so which — with those
 * campaign rules applied.
 *
 * Two deliberate rules:
 *
 *   - A spot with no campaign behaves exactly as it did before campaigns
 *     existed (enabled + interval due). Upgrading must not silence anyone's
 *     jingles.
 *   - Caps are counted from `spot_plays`, the same rows the sponsor report is
 *     built from, so the scheduler cannot believe a number the invoice does not.
 */
import { and, eq, gte, sql, type SQL } from "drizzle-orm";
import { db } from "./db";
import { mediaFiles, spotCampaigns, spotPlays, spots } from "./schema";

export type DueSpot = {
  spot: typeof spots.$inferSelect;
  /** The campaign that allowed it, or null for a spot without campaigns. */
  campaign: typeof spotCampaigns.$inferSelect | null;
};

export type CampaignStats = {
  spotId: string;
  today: number;
  week: number;
  total: number;
  lastPlayedAt: string | null;
};

/** Local midnight — the same clock `minuteNow()` in src/lib/rotation.ts uses. */
function dayStart(now = new Date()): Date {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  return start;
}

/** Monday 00:00 of the current week, in local time. */
function weekStart(now = new Date()): Date {
  const start = dayStart(now);
  const day = (start.getDay() + 6) % 7; // 0 = Monday
  start.setDate(start.getDate() - day);
  return start;
}

function minuteOfDay(now = new Date()): number {
  return now.getHours() * 60 + now.getMinutes();
}

/** Is `minute` inside a campaign's daypart? A window may wrap past midnight. */
function inDaypart(startMinute: number, endMinute: number, minute: number): boolean {
  if (startMinute === endMinute) return true;
  if (startMinute < endMinute) return minute >= startMinute && minute < endMinute;
  return minute >= startMinute || minute < endMinute;
}

/** Play counts per spot for the day and week windows, one query each. */
export async function campaignStats(stationId: string): Promise<Map<string, CampaignStats>> {
  const since = weekStart();
  const today = dayStart();
  const rows = await db()
    .select({
      spotId: spotPlays.spotId,
      ts: spotPlays.ts,
    })
    .from(spotPlays)
    .where(and(eq(spotPlays.stationId, stationId), gte(spotPlays.ts, since)));

  const out = new Map<string, CampaignStats>();
  for (const row of rows) {
    const entry = out.get(row.spotId) ?? { spotId: row.spotId, today: 0, week: 0, total: 0, lastPlayedAt: null };
    entry.week += 1;
    if (row.ts >= today) entry.today += 1;
    if (!entry.lastPlayedAt || row.ts.toISOString() > entry.lastPlayedAt) entry.lastPlayedAt = row.ts.toISOString();
    out.set(row.spotId, entry);
  }
  return out;
}

/** Used when a row carries no interval (it has always defaulted to 30). */
const DEFAULT_SPOT_INTERVAL = 30;

/** The instant a spot's interval must have passed before it is due again. */
function spotDueCutoff(intervalMinutes: number, now: Date): Date {
  const interval = intervalMinutes > 0 ? intervalMinutes : DEFAULT_SPOT_INTERVAL;
  return new Date(now.getTime() - interval * 60_000);
}

/**
 * Whether a spot's interval has passed at `now`. The one definition of the
 * interval rule: `nextDueSpot` asks this in JS and the claim asks the same
 * question in SQL (`spotClaimSql`), so the two cannot disagree about a row.
 */
export function spotIsDue(lastPlayedAt: Date | null, intervalMinutes: number, now: Date): boolean {
  return !lastPlayedAt || lastPlayedAt <= spotDueCutoff(intervalMinutes, now);
}

/**
 * The atomic claim on a due spot.
 *
 * Rotations can overlap: the scheduler's periodic tick and a rebuild from the
 * Playlists tab (a save, a Rescan) each call `refreshRotation`, and both can read
 * the same spot as due before either writes it. The queue entry and the
 * proof-of-play row are written after this claim, so without it the spot could
 * be queued once by each run and counted twice.
 *
 * The UPDATE *is* the claim: its WHERE repeats the interval rule `nextDueSpot`
 * applied, so Postgres lets exactly one concurrent statement through. The loser
 * blocks on the row lock, re-evaluates the predicate against the winner's new
 * `last_played_at`, matches nothing, and returns no rows. `count` decides what
 * winning means: an airing (`plays + 1`) or a skip (the interval is spent, but
 * `plays` must not move because nothing aired).
 */
export type SpotClaim = {
  stationId: string;
  spotId: string;
  intervalMinutes: number;
  /** true for an airing, false for a skip. */
  count: boolean;
  /** The instant the due test used — passing it keeps claim and test identical. */
  now: Date;
};

export function spotClaimSql(claim: SpotClaim): SQL {
  return sql`UPDATE spots
    SET last_played_at = ${claim.now}, plays = plays + ${claim.count ? 1 : 0}
    WHERE id = ${claim.spotId}
      AND station_id = ${claim.stationId}
      AND (last_played_at IS NULL OR last_played_at <= ${spotDueCutoff(claim.intervalMinutes, claim.now)})
    RETURNING id`;
}

/** True for the single caller that took the spot. */
export async function claimSpot(claim: SpotClaim): Promise<boolean> {
  const result = await db().execute(spotClaimSql(claim));
  return result.rows.length === 1;
}

/**
 * The spot the next tick should append, or null. Order is the spot's own
 * creation order (the same order the old `find()` walked), so adding campaigns
 * changes eligibility, never precedence among equally eligible spots.
 */
export async function nextDueSpot(stationId: string, now = new Date()): Promise<DueSpot | null> {
  const [spotRows, campaignRows, stats] = await Promise.all([
    db().select().from(spots).where(eq(spots.stationId, stationId)),
    db().select().from(spotCampaigns).where(eq(spotCampaigns.stationId, stationId)),
    campaignStats(stationId),
  ]);
  const minute = minuteOfDay(now);
  const campaignsFor = new Map<string, (typeof spotCampaigns.$inferSelect)[]>();
  for (const campaign of campaignRows) {
    const list = campaignsFor.get(campaign.spotId) ?? [];
    list.push(campaign);
    campaignsFor.set(campaign.spotId, list);
  }

  for (const spot of spotRows) {
    if (!spot.enabled) continue;
    if (!spotIsDue(spot.lastPlayedAt, spot.intervalMinutes, now)) continue;
    const campaigns = campaignsFor.get(spot.id) ?? [];
    if (campaigns.length === 0) return { spot, campaign: null };

    const statsFor = stats.get(spot.id);
    const allowed = campaigns.find((campaign) => {
      if (!campaign.active) return false;
      if (campaign.startsAt && now < campaign.startsAt) return false;
      if (campaign.endsAt && now > campaign.endsAt) return false;
      if (!inDaypart(campaign.startMinute, campaign.endMinute, minute)) return false;
      if (campaign.maxPerDay > 0 && (statsFor?.today ?? 0) >= campaign.maxPerDay) return false;
      if (campaign.maxPerWeek > 0 && (statsFor?.week ?? 0) >= campaign.maxPerWeek) return false;
      return true;
    });
    // A campaign exists for this spot but none permits an airing now: the spot
    // waits. That is the whole point of a cap — the interval alone would keep
    // playing it past what the sponsor bought.
    if (allowed) return { spot, campaign: allowed };
  }
  return null;
}

/** Campaign list for the dashboard, with the play counts the caps count. */
export async function campaignBoard(stationId: string): Promise<{
  spots: { id: string; title: string; kind: string; intervalMinutes: number; enabled: boolean; today: number; week: number }[];
  campaigns: (typeof spotCampaigns.$inferSelect & { today: number; week: number; total: number })[];
}> {
  const [spotRows, campaignRows, stats, media] = await Promise.all([
    db().select().from(spots).where(eq(spots.stationId, stationId)),
    db().select().from(spotCampaigns).where(eq(spotCampaigns.stationId, stationId)),
    campaignStats(stationId),
    db().select({ id: mediaFiles.id, title: mediaFiles.title, path: mediaFiles.path }).from(mediaFiles).where(eq(mediaFiles.stationId, stationId)),
  ]);
  const titleById = new Map(media.map((m) => [m.id, m.title || m.path.split("/").pop() || "spot"]));
  return {
    spots: spotRows.map((spot) => ({
      id: spot.id,
      title: titleById.get(spot.mediaId) ?? "spot",
      kind: spot.kind,
      intervalMinutes: spot.intervalMinutes,
      enabled: spot.enabled,
      today: stats.get(spot.id)?.today ?? 0,
      week: stats.get(spot.id)?.week ?? 0,
    })),
    campaigns: campaignRows.map((campaign) => ({
      ...campaign,
      today: stats.get(campaign.spotId)?.today ?? 0,
      week: stats.get(campaign.spotId)?.week ?? 0,
      total: stats.get(campaign.spotId)?.total ?? 0,
    })),
  };
}

/** Proof-of-play detail for one spot: the rows a sponsor report is built from. */
export async function spotProofOfPlay(stationId: string, spotId: string, days = 30) {
  const since = new Date(Date.now() - Math.max(1, days) * 86_400_000);
  const rows = await db()
    .select({ ts: spotPlays.ts })
    .from(spotPlays)
    .where(and(eq(spotPlays.stationId, stationId), eq(spotPlays.spotId, spotId), gte(spotPlays.ts, since)))
    .orderBy(sql`${spotPlays.ts} asc`);
  return { days, plays: rows.map((row) => row.ts.toISOString()), count: rows.length };
}
