import Link from "next/link";
import type { Metadata } from "next";
import { and, eq } from "drizzle-orm";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { artistFollows, stationFollows, stations } from "@/lib/schema";
import { getCurrentUser } from "@/lib/auth";
import { getNowPlaying } from "@/lib/nowplaying";
import { currentShow, fmtMinute, nextShow, stationShows } from "@/lib/schedule";
import { splitTitle } from "@/lib/history";
import { stripeConfigured } from "@/lib/tips";
import { activeMembership, stationTiers } from "@/lib/memberships";
import { NowPlayingTicker, RequestForm, TipForm } from "@/components/public-now";
import { TrackFeedback } from "@/components/track-feedback";
import { SongIdCard } from "@/components/song-id";
import { TrackInfoCard } from "@/components/track-info";
import { FollowControls, JoinMembership } from "@/components/public-actions";
import { stationTheme, stationThemeStyle } from "@/lib/themes";

export const dynamic = "force-dynamic";

async function findStation(slug: string) {
  const rows = await db().select().from(stations).where(eq(stations.slug, slug)).limit(1);
  return rows[0] ?? null;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const st = await findStation(slug);
  if (!st) return { title: "Not found" };
  return {
    title: `Now playing — ${st.name}`,
    description: `Live now-playing, requests, memberships and tips for ${st.name}.`,
  };
}

/**
 * Public "Now playing" page (features 1, 2, 6, 8, 10) — the shareable live
 * card for a station: what's on air, requests, membership tiers,
 * follows/reminders and tips.
 */
export default async function NowPlayingPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const st = await findStation(slug);
  if (!st) notFound();

  const [np, shows, tiers, viewer] = await Promise.all([
    getNowPlaying(st),
    stationShows(st.id),
    stationTiers(st.id),
    getCurrentUser(),
  ]);
  const onAir = currentShow(shows);
  const upNext = nextShow(shows);
  const artist = np.title ? splitTitle(np.title).artist : null;

  const member = viewer ? await activeMembership(viewer.id, st.id) : null;
  let followingStation = false;
  let followingArtist = false;
  if (viewer) {
    const followRows = await db()
      .select({ id: stationFollows.id })
      .from(stationFollows)
      .where(and(eq(stationFollows.userId, viewer.id), eq(stationFollows.stationId, st.id)))
      .limit(1);
    followingStation = !!followRows[0];
    if (artist) {
      const artistRows = await db()
        .select({ id: artistFollows.id })
        .from(artistFollows)
        .where(and(eq(artistFollows.userId, viewer.id), eq(artistFollows.artist, artist)))
        .limit(1);
      followingArtist = !!artistRows[0];
    }
  }

  const activeTiers = tiers
    .filter((t) => t.active)
    .map((t) => ({
      id: t.id,
      name: t.name,
      priceCents: t.priceCents,
      interval: t.interval,
      perks: t.perks,
    }));

  // A chosen station preset paints this page's cards/buttons; without one the
  // page inherits the visitor's panel theme and only takes the accent ramp.
  const theme = stationTheme(st.theme, st.accent, "panel");

  return (
    <div
      className="mx-auto max-w-2xl space-y-5"
      style={stationThemeStyle(theme)}
    >
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <span className="badge badge-ember">Live</span>
          <h1 className="mt-2 text-3xl font-bold tracking-tight">{st.name}</h1>
          {st.tagline ? <p className="mt-1 text-muted">{st.tagline}</p> : null}
        </div>
        <Link href={`/s/${st.slug || st.id}`} className="btn btn-ghost !py-1.5 !text-sm">
          ← Station page
        </Link>
      </header>

      <NowPlayingTicker
        stationId={st.id}
        accent={st.accent}
        initial={{ title: np.title, listeners: np.listeners, online: np.online }}
      />

      {/* Rotation feedback: like, skip or dislike the track on air. */}
      {st.kind !== "video" ? (
        <TrackFeedback stationId={st.id} initialTitle={np.online ? np.title : null} />
      ) : null}

      {/* Release facts (MusicBrainz) and lyrics (LRCLIB) for the on-air song */}
      <TrackInfoCard stationId={st.id} accent={st.accent} />

      {/* Identify the track from the audio itself — for streams whose metadata
          is missing or wrong. Hidden until a recognition key is configured, and
          kept under LRCLIB's lyrics rather than over them. */}
      <SongIdCard
        stationId={st.id}
        accent={st.accent}
        canConfigure={viewer?.role === "admin" || viewer?.id === st.userId}
      />

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="card p-5">
          <div className="text-xs font-semibold uppercase tracking-wide text-muted">On air now</div>
          <div className="mt-2 font-bold">{onAir ? onAir.title : "Rotation / AutoDJ"}</div>
          <div className="mt-1 text-sm text-muted">
            {onAir
              ? `${fmtMinute(onAir.startMinute)}–${fmtMinute(onAir.endMinute)}${onAir.djName ? ` · ${onAir.djName}` : ""}`
              : upNext
                ? `Up next: ${upNext.title}`
                : "No scheduled shows"}
          </div>
        </div>
        <div className="card p-5">
          <div className="text-xs font-semibold uppercase tracking-wide text-muted">More</div>
          <div className="mt-2 flex flex-wrap gap-2">
            <Link className="btn btn-ghost !py-1.5 !text-sm" href={`/s/${st.slug || st.id}/history`}>
              Recently played
            </Link>
            <Link className="btn btn-ghost !py-1.5 !text-sm" href={`/s/${st.slug || st.id}/episodes`}>
              Episodes
            </Link>
            <a className="btn btn-ghost !py-1.5 !text-sm" href={`/api/stations/${st.id}/podcast`}>
              Podcast RSS
            </a>
          </div>
        </div>
      </div>

      <FollowControls
        stationId={st.id}
        stationSlug={st.slug || st.id}
        artist={artist}
        signedIn={!!viewer}
        followingStation={followingStation}
        followingArtist={followingArtist}
      />

      <JoinMembership
        stationId={st.id}
        stationSlug={st.slug || st.id}
        tiers={activeTiers}
        signedIn={!!viewer}
        isMember={!!member}
        configured={stripeConfigured()}
      />

      <RequestForm stationId={st.id} />

      <TipForm stationId={st.id} stationName={st.name} configured={stripeConfigured()} />
    </div>
  );
}
