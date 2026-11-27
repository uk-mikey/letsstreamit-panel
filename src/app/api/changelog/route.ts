import { getAutoUpdateDetail } from "@/lib/auto-update";
import { buildChangelogFeed } from "@/lib/changelog";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * The release changelog as a feed, for something that is not this panel — the
 * project's own site renders letsstreamit.com/changelog from it (see
 * src/lib/changelog.ts). Public on purpose: it is the same release notes the
 * admin update screen already shows, and it carries no configuration.
 *
 * CORS is open so the site can fetch it from the browser as well as from its
 * build; nothing here is per-install except the version, which the feed names.
 */
export async function GET() {
  const detail = await getAutoUpdateDetail();
  const feed = buildChangelogFeed({
    latest:
      detail && detail.latestVersion
        ? {
            version: detail.latestVersion,
            notes: detail.notes,
            publishedAt: detail.publishedAt,
            url: detail.releaseUrl,
          }
        : null,
    history: detail?.extra?.changelog,
  });
  return Response.json(feed, {
    headers: {
      "cache-control": "public, max-age=300, stale-while-revalidate=3600",
      "access-control-allow-origin": "*",
    },
  });
}
