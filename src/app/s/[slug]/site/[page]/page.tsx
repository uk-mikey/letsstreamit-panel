import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { DjSite } from "@/components/dj-site";
import { findSitePage, paragraphs, publishedSiteBySlug } from "@/lib/site";

export const dynamic = "force-dynamic";

/**
 * A custom page of a station's DJ website (/s/<slug>/site/<page>).
 *
 * The page is resolved from the *published site document*, so a page that the
 * owner deleted, or one on an unpublished site, 404s exactly like a slug that
 * never existed.
 */

type Params = { slug: string; page: string };

export async function generateMetadata({
  params,
}: {
  params: Promise<Params>;
}): Promise<Metadata> {
  const { slug, page } = await params;
  const found = await publishedSiteBySlug(slug);
  const sitePage = found ? findSitePage(found.doc, page) : null;
  if (!found || !sitePage) return { title: "Page not found" };
  const lead = paragraphs(sitePage.body)[0] ?? "";
  return {
    title: `${sitePage.title} — ${found.station.name}`,
    description: lead.slice(0, 160) || `A page on ${found.station.name}'s DJ website.`,
  };
}

export default async function StationDjSiteSubPage({
  params,
}: {
  params: Promise<Params>;
}) {
  const { slug, page } = await params;
  const found = await publishedSiteBySlug(slug);
  if (!found) notFound();
  const sitePage = findSitePage(found.doc, page);
  if (!sitePage) notFound();

  return <DjSite station={found.station} doc={found.doc} activePage={sitePage} />;
}
