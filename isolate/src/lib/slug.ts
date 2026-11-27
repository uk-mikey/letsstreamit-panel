import { eq } from "drizzle-orm";
import { db } from "./db";
import { stations } from "./schema";

/** URL-safe slug from an arbitrary station name. */
export function slugify(input: string): string {
  const base = input
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
  return base || "station";
}

/** True when the slug is a valid, safe path segment. */
export function validSlug(slug: string): boolean {
  return /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/.test(slug);
}

/** Finds a slug not in use (optionally excluding the current station). */
export async function uniqueSlug(desired: string, excludeId?: string): Promise<string> {
  const root = slugify(desired);
  let candidate = root;
  for (let i = 2; i < 500; i++) {
    const rows = await db()
      .select({ id: stations.id })
      .from(stations)
      .where(eq(stations.slug, candidate))
      .limit(1);
    if (!rows[0] || rows[0].id === excludeId) return candidate;
    candidate = `${root}-${i}`;
  }
  return `${root}-${Date.now().toString(36)}`;
}

/** Assigns slugs to stations created before the landing-page feature. */
export async function backfillSlugs(): Promise<void> {
  const rows = await db()
    .select({ id: stations.id, name: stations.name, slug: stations.slug })
    .from(stations);
  for (const r of rows) {
    if (r.slug) continue;
    const slug = await uniqueSlug(r.name, r.id);
    await db().update(stations).set({ slug }).where(eq(stations.id, r.id));
  }
}
