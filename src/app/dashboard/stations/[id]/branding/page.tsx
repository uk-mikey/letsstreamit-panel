import Link from "next/link";
import { headers } from "next/headers";
import { requireStationOwner } from "@/lib/stations";
import { BrandingForm } from "@/components/branding-form";
import { TrackBadgeCard } from "@/components/track-badge-card";
import { HeadingIcon } from "@/components/heading-icon";

export const dynamic = "force-dynamic";

/** Landing page tab: public page slug, branding, socials and tune-in links. */
export default async function StationBrandingPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const { st } = await requireStationOwner(id);

  const h = await headers();
  const host = h.get("x-forwarded-host") || h.get("host") || "localhost";
  const proto = h.get("x-forwarded-proto") || "http";
  const origin = `${proto}://${host}`;

  return (
    <div className="card p-6">
      <div className="flex items-end justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-bold">
            <HeadingIcon icon="🎨" />
            Landing page &amp; branding
          </h2>
          <p className="mt-1 text-sm text-muted">
            Profile image, custom background, accent colors, public page theme, now playing and
            tune-in links on a public page for this station.
          </p>
        </div>
        {st.slug ? (
          <Link
            href={`/s/${st.slug}`}
            target="_blank"
            className="btn btn-ghost !py-1.5 !text-sm shrink-0"
          >
            View public page ↗
          </Link>
        ) : null}
      </div>
      <div className="mt-4 max-w-2xl">
        <BrandingForm
          stationId={st.id}
          origin={origin}
          initial={{
            stationName: st.name,
            tagline: st.tagline,
            accent: st.accent,
            slug: st.slug,
            hasLogo: !!st.logoPath,
            hasBackground: !!st.backgroundPath,
            backgroundPreset: st.backgroundPreset,
            theme: st.theme,
            genre: st.genre,
            directoryOptIn: st.directoryOptIn,
            kind: st.kind,
            musesEnabled: st.musesEnabled,
            musesSkin: st.musesSkin,
            musesVolume: st.musesVolume,
            musesAutoplay: st.musesAutoplay,
            socialFacebook: st.socialFacebook,
            socialX: st.socialX,
            socialYoutube: st.socialYoutube,
            socialInstagram: st.socialInstagram,
            socialWebsite: st.socialWebsite,
          }}
        />
      </div>

      <div className="mt-8 max-w-2xl border-t border-edge pt-6">
        <TrackBadgeCard
          stationId={st.id}
          stationName={st.name}
          origin={origin}
          slug={st.slug}
        />
      </div>
    </div>
  );
}
