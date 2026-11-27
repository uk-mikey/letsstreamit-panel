/**
 * Sponsor portal — a read-only report an advertiser can open without an account.
 *
 * The station already computes what a sponsor got (src/lib/reports.ts) but it
 * was only ever visible inside the dashboard, which is not something you can
 * send to an advertiser. A link is created per sponsor, hashed at rest exactly
 * like an API key, and can be revoked; the page it opens shows plays per spot,
 * a daily timeline and an explicit reach *estimate* (plays × the average
 * audience in the window — labelled as an estimate, because the panel knows how
 * many people were listening, not how many heard that spot).
 *
 * The token is the whole authorization, so it is long, random, stored only as a
 * SHA-256, and every read is counted: an owner can see whether it was opened.
 */
import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import { db } from "./db";
import { listenerStats, mediaFiles, spotPlays, sponsorLinks, spots, stations } from "./schema";
import { RateWindow } from "./rate-window";

export type SponsorLink = typeof sponsorLinks.$inferSelect;

/**
 * Caps view-count writes for one link: a crawler looping the page must not turn
 * every request into an UPDATE. Over budget the page still renders — only the
 * counter stops moving.
 */
const viewCounter = new RateWindow(60_000, 120);

function hashToken(token: string): string {
  return createHash("sha256").update(`sponsor:${token}`).digest("hex");
}

function clean(value: unknown, max: number): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

/** Read a stored spot-id list. Anything that is not a UUID is dropped. */
export function parseSpotIds(csv: string | null | undefined): string[] {
  return (csv ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s))
    .slice(0, 50);
}

export type CreateInput = { sponsor: string; contactNote: string; spotIds: string[]; includeJingles: boolean; days: number };

export function parseCreate(input: unknown): { value?: CreateInput; error?: string } {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { error: "Expected a JSON object." };
  const body = input as Record<string, unknown>;
  const sponsor = clean(body.sponsor, 80);
  if (!sponsor) return { error: "A sponsor name is required." };
  const days = Math.round(Number(body.days ?? 365));
  if (!Number.isFinite(days) || days < 1 || days > 1095) return { error: "days must be between 1 and 1095." };
  const spotIds = Array.isArray(body.spotIds) ? parseSpotIds(body.spotIds.join(",")) : [];
  return {
    value: {
      sponsor,
      contactNote: clean(body.contactNote, 200),
      spotIds,
      includeJingles: body.includeJingles !== false,
      days,
    },
  };
}

/**
 * Create a link. The plaintext token is returned exactly once; only the hash is
 * stored, so a lost link is re-issued rather than recovered.
 */
export async function createSponsorLink(
  stationId: string,
  actorId: string,
  input: CreateInput
): Promise<{ token: string; link: SponsorLink }> {
  const token = randomBytes(24).toString("base64url");
  const rows = await db()
    .insert(sponsorLinks)
    .values({
      stationId,
      tokenHash: hashToken(token),
      sponsor: input.sponsor,
      contactNote: input.contactNote,
      includeJingles: input.includeJingles,
      spotIds: input.spotIds.join(","),
      createdBy: actorId,
      expiresAt: new Date(Date.now() + input.days * 86_400_000),
    })
    .returning();
  return { token, link: rows[0] };
}

export async function listSponsorLinks(stationId: string, limit = 50): Promise<SponsorLink[]> {
  return db()
    .select()
    .from(sponsorLinks)
    .where(eq(sponsorLinks.stationId, stationId))
    .orderBy(desc(sponsorLinks.createdAt))
    .limit(limit);
}

export async function revokeSponsorLink(stationId: string, id: string): Promise<boolean> {
  const rows = await db()
    .update(sponsorLinks)
    .set({ revokedAt: new Date() })
    .where(and(eq(sponsorLinks.id, id), eq(sponsorLinks.stationId, stationId)))
    .returning({ id: sponsorLinks.id });
  return rows.length > 0;
}

export type ResolvedLink = { link: SponsorLink; station: typeof stations.$inferSelect };

/**
 * Turn a token into its link and station. Expired and revoked links resolve to
 * nothing, and an unknown token is indistinguishable from a revoked one — the
 * page says the same thing either way.
 */
export async function resolveSponsorLink(token: string): Promise<ResolvedLink | null> {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return null;
  const rows = await db()
    .select()
    .from(sponsorLinks)
    .where(and(eq(sponsorLinks.tokenHash, hashToken(token)), isNull(sponsorLinks.revokedAt)))
    .limit(1);
  const link = rows[0];
  if (!link) return null;
  if (link.expiresAt && link.expiresAt.getTime() < Date.now()) return null;
  const stationRows = await db().select().from(stations).where(eq(stations.id, link.stationId)).limit(1);
  const station = stationRows[0];
  if (!station) return null;
  // Counting reads must never fail the read itself. Incremented in SQL rather
  // than from the value just read: two opens at once would otherwise record one.
  try {
    if (viewCounter.hit(link.id)) {
      await db()
        .update(sponsorLinks)
        .set({ viewCount: sql`${sponsorLinks.viewCount} + 1`, lastViewedAt: new Date() })
        .where(eq(sponsorLinks.id, link.id));
    }
  } catch {
    /* view counting is best effort */
  }
  return { link, station };
}

export type SponsorReportRow = {
  spot: string;
  kind: string;
  plays: number;
  lastPlayed: Date | null;
  configuredInterval: number;
};

export type SponsorPortalReport = {
  from: Date;
  to: Date;
  rows: SponsorReportRow[];
  totalPlays: number;
  averageListeners: number;
  /** plays × averageListeners, rounded — labelled an estimate in the UI. */
  reachEstimate: number;
  daily: { day: string; plays: number }[];
  /** Spots matching the link's selection, for the CSV. */
  spotCount: number;
};

export function portalRange(days = 30): { from: Date; to: Date } {
  const to = new Date();
  return { from: new Date(to.getTime() - Math.max(1, days) * 86_400_000), to };
}

/**
 * What the sponsor sees. Scoped to the link's own spot selection when it has
 * one; otherwise every sponsor spot on the station (jingles excluded unless the
 * link asked for them).
 */
export async function sponsorPortalReport(
  stationId: string,
  link: Pick<SponsorLink, "spotIds" | "includeJingles">,
  range: { from: Date; to: Date }
): Promise<SponsorPortalReport> {
  const ids = parseSpotIds(link.spotIds);
  const spotFilter = ids.length > 0
    ? and(eq(spots.stationId, stationId), inArray(spots.id, ids))
    : link.includeJingles
      ? eq(spots.stationId, stationId)
      : and(eq(spots.stationId, stationId), eq(spots.kind, "sponsor"));

  const rows = await db()
    .select({
      spot: sql<string>`coalesce(${mediaFiles.title}, ${mediaFiles.path})`,
      kind: spots.kind,
      plays: sql<number>`count(${spotPlays.id})::int`,
      lastPlayed: sql<Date | null>`max(${spotPlays.ts})`,
      configuredInterval: spots.intervalMinutes,
    })
    .from(spots)
    .innerJoin(mediaFiles, eq(spots.mediaId, mediaFiles.id))
    .leftJoin(
      spotPlays,
      and(eq(spotPlays.spotId, spots.id), gte(spotPlays.ts, range.from), lte(spotPlays.ts, range.to))
    )
    .where(spotFilter)
    .groupBy(spots.id, sql`coalesce(${mediaFiles.title}, ${mediaFiles.path})`, spots.kind, spots.intervalMinutes)
    .orderBy(sql`count(${spotPlays.id}) desc`);

  const spotIds = ids.length > 0 ? ids : (
    await db().select({ id: spots.id }).from(spots).where(spotFilter)
  ).map((s) => s.id);

  const daily = spotIds.length === 0
    ? []
    : (
        await db()
          .select({
            day: sql<string>`to_char(date_trunc('day', ${spotPlays.ts}), 'YYYY-MM-DD')`,
            plays: sql<number>`count(*)::int`,
          })
          .from(spotPlays)
          .where(
            and(
              eq(spotPlays.stationId, stationId),
              inArray(spotPlays.spotId, spotIds),
              gte(spotPlays.ts, range.from),
              lte(spotPlays.ts, range.to)
            )
          )
          .groupBy(sql`date_trunc('day', ${spotPlays.ts})`)
          .orderBy(sql`date_trunc('day', ${spotPlays.ts})`)
      );

  const avg = await db()
    .select({ average: sql<number>`coalesce(round(avg(${listenerStats.listeners}))::int, 0)` })
    .from(listenerStats)
    .where(
      and(
        eq(listenerStats.stationId, stationId),
        gte(listenerStats.ts, range.from),
        lte(listenerStats.ts, range.to)
      )
    );

  const totalPlays = rows.reduce((sum, r) => sum + r.plays, 0);
  const averageListeners = avg[0]?.average ?? 0;
  return {
    from: range.from,
    to: range.to,
    rows,
    totalPlays,
    averageListeners,
    reachEstimate: totalPlays * averageListeners,
    daily,
    spotCount: spotIds.length,
  };
}
