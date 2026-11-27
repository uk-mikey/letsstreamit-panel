/**
 * Storage for a station's editable DJ website (migration 0017).
 *
 * The pure half — caps, validation, slugs, nav — lives in src/lib/site-shared.ts
 * so the client editor can use it without dragging `pg` into the browser
 * bundle; this module adds the two tables and re-exports all of it, so a server
 * caller only ever imports from here.
 *
 * Pages are reconciled by slug on save: a renamed page keeps its id, a removed
 * one is deleted, and the array order becomes `position`.
 */
import { asc, eq, inArray } from "drizzle-orm";
import { db } from "./db";
import { stationSitePages, stationSites, stations } from "./schema";
import {
  emptySite,
  parseLinksJson,
  sanitizePages,
  sanitizeSite,
  sitePublished,
  type SiteContent,
  type SiteDoc,
} from "./site-shared";
import type { StationRow } from "./types";

export * from "./site-shared";

function toContent(row: typeof stationSites.$inferSelect): SiteContent {
  return {
    enabled: row.enabled,
    headline: row.headline,
    intro: row.intro,
    about: row.about,
    genres: row.genres,
    contactEmail: row.contactEmail,
    bookingNote: row.bookingNote,
    showSchedule: row.showSchedule,
    showEpisodes: row.showEpisodes,
    showDownloads: row.showDownloads,
    links: parseLinksColumn(row.links),
    updatedAt: row.updatedAt instanceof Date ? row.updatedAt.toISOString() : null,
  };
}

/** The stored `links` column back to rows, re-validated on read. */
function parseLinksColumn(raw: string | null): SiteContent["links"] {
  return parseLinksJson(raw);
}

/** Read a station's site (defaults when the owner has never saved one). */
export async function getSiteDoc(stationId: string): Promise<SiteDoc> {
  const siteRows = await db()
    .select()
    .from(stationSites)
    .where(eq(stationSites.stationId, stationId))
    .limit(1);
  const pageRows = await db()
    .select()
    .from(stationSitePages)
    .where(eq(stationSitePages.stationId, stationId))
    .orderBy(asc(stationSitePages.position), asc(stationSitePages.slug));
  return {
    site: siteRows[0] ? toContent(siteRows[0]) : emptySite(),
    pages: pageRows.map((p) => ({
      id: p.id,
      slug: p.slug,
      title: p.title,
      body: p.body,
      position: p.position,
    })),
  };
}

/**
 * Save the whole document (site + pages) in one call: the editor holds it all in
 * local state, so a partial save would leave the two halves disagreeing.
 *
 * Sequential statements rather than a transaction: every step is idempotent, so
 * a failure midway leaves a superset of the requested state that the next save
 * corrects.
 */
export async function saveSiteDoc(
  stationId: string,
  input: unknown,
  userId: string | null
): Promise<SiteDoc> {
  const clean = sanitizeSite(input);
  const pages = sanitizePages((input as Record<string, unknown> | null)?.pages);
  const now = new Date();
  const stored = {
    enabled: clean.enabled,
    headline: clean.headline,
    intro: clean.intro,
    about: clean.about,
    genres: clean.genres,
    contactEmail: clean.contactEmail,
    bookingNote: clean.bookingNote,
    showSchedule: clean.showSchedule,
    showEpisodes: clean.showEpisodes,
    showDownloads: clean.showDownloads,
    links: JSON.stringify(clean.links),
  };

  await db()
    .insert(stationSites)
    .values({ stationId, ...stored, updatedAt: now, updatedBy: userId })
    .onConflictDoUpdate({
      target: stationSites.stationId,
      set: { ...stored, updatedAt: now, updatedBy: userId },
    });

  const existing = await db()
    .select({ id: stationSitePages.id, slug: stationSitePages.slug })
    .from(stationSitePages)
    .where(eq(stationSitePages.stationId, stationId));
  const keep = new Set(pages.map((p) => p.slug));
  const drop = existing.filter((r) => !keep.has(r.slug)).map((r) => r.id);
  if (drop.length) {
    await db().delete(stationSitePages).where(inArray(stationSitePages.id, drop));
  }

  for (const [position, page] of pages.entries()) {
    await db()
      .insert(stationSitePages)
      .values({
        stationId,
        slug: page.slug,
        title: page.title,
        body: page.body,
        position,
      })
      .onConflictDoUpdate({
        target: [stationSitePages.stationId, stationSitePages.slug],
        set: { title: page.title, body: page.body, position, updatedAt: now },
      });
  }

  return getSiteDoc(stationId);
}

/** Unpublish *and* clear a site: the row and every page are removed. */
export async function resetSiteDoc(stationId: string): Promise<void> {
  await db().delete(stationSitePages).where(eq(stationSitePages.stationId, stationId));
  await db().delete(stationSites).where(eq(stationSites.stationId, stationId));
}

/**
 * Public read by station slug: null when the slug is unknown *or* the site is
 * unpublished — an unpublished site must be indistinguishable from a missing
 * one.
 */
export async function publishedSiteBySlug(
  slug: string
): Promise<{ station: StationRow; doc: SiteDoc } | null> {
  const rows = await db().select().from(stations).where(eq(stations.slug, slug)).limit(1);
  const station = rows[0];
  if (!station) return null;
  const doc = await getSiteDoc(station.id);
  if (!sitePublished(doc.site)) return null;
  return { station, doc };
}

/** Does this station have a published DJ website? (One small row.) */
export async function siteIsPublished(stationId: string): Promise<boolean> {
  const rows = await db()
    .select({ enabled: stationSites.enabled })
    .from(stationSites)
    .where(eq(stationSites.stationId, stationId))
    .limit(1);
  return rows[0]?.enabled === true;
}
