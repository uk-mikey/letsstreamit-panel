import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { DjSite } from "@/components/dj-site";
import { publishedSiteBySlug } from "@/lib/site";

export const dynamic = "force-dynamic";

/**
 * The home view of a station's DJ website (/s/<slug>/site).
 *
 * 404s when the slug is unknown *or* the site is unpublished
 * (publishedSiteBySlug collapses both), so a draft is not discoverable by
 * guessing the URL.
 */

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const found = await publishedSiteBySlug(slug);
  if (!found) return { title: "DJ website not found" };
  const { station, doc } = found;
  return {
    title: `${doc.site.headline || station.name} — DJ website`,
    description:
      doc.site.intro ||
      station.tagline ||
      `Links, shows and booking for ${station.name}, powered by LetsStreamIt.`,
  };
}

export default async function StationDjSitePage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const found = await publishedSiteBySlug(slug);
  if (!found) notFound();

  return <DjSite station={found.station} doc={found.doc} activePage={null} />;
}
