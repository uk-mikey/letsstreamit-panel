import Link from "next/link";
import { headers } from "next/headers";
import { requireStationOwner } from "@/lib/stations";
import { getSiteDoc, sitePath } from "@/lib/site";
import { WebsiteEditor } from "@/components/website-editor";
import { HeadingIcon } from "@/components/heading-icon";

export const dynamic = "force-dynamic";

/**
 * Website tab: the station's editable DJ website (src/lib/site.ts).
 *
 * Owner-only, like the other authored-public-page tabs — crew members operate
 * the station, they do not write its public site.
 */
export default async function StationWebsitePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const { st } = await requireStationOwner(id);
  const doc = await getSiteDoc(st.id);

  const h = await headers();
  const host = h.get("x-forwarded-host") || h.get("host") || "localhost";
  const proto = h.get("x-forwarded-proto") || "http";
  const path = sitePath(st);
  const publicUrl = `${proto}://${host}${path}`;

  return (
    <div className="card p-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-bold">
            <HeadingIcon icon="🌐" />
            DJ website
          </h2>
          <p className="mt-1 max-w-2xl text-sm text-muted">
            A hand-written site for this station&rsquo;s DJ: a headline, a bio, links, contact
            details and any number of extra pages. Served at{" "}
            <span className="font-mono text-xs text-foreground">{path}</span> — the landing page it
            links from is the generated page built from your branding, so the two never fight.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {st.slug ? (
            <Link href={path} target="_blank" className="btn btn-ghost">
              View site ↗
            </Link>
          ) : (
            <span className="text-xs text-muted" title="Set a public slug first">
              Needs a public slug
            </span>
          )}
          <Link
            href={`/dashboard/stations/${st.id}/branding`}
            className="btn btn-ghost"
          >
            Branding
          </Link>
        </div>
      </div>

      <div className="mt-5">
        <WebsiteEditor stationId={st.id} initial={doc} publicUrl={publicUrl} hasSlug={!!st.slug} />
      </div>
    </div>
  );
}
