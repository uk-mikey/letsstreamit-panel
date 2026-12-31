import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { headers } from "next/headers";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { getNowPlaying } from "@/lib/nowplaying";
import { publicHost } from "@/lib/settings";
import { tuneInFor } from "@/lib/tune-in";
import { engineLabel } from "@/lib/engines";
import { StationIntegrations } from "@/components/station-integrations";
import { RadioPlayer } from "@/components/radio-player";
import { LivePolls } from "@/components/live-polls";
import { TrackHype } from "@/components/track-hype";
import { TrackFeedback } from "@/components/track-feedback";
import { VideoPlayer } from "@/components/video-player";
import { videoStatus } from "@/lib/video";
import { LastfmCard } from "@/components/lastfm-card";
import { SongIdCard } from "@/components/song-id";
import { TrackInfoCard } from "@/components/track-info";
import { ListenerMapView } from "@/components/listener-map";
import { listenerMapData } from "@/lib/listener-map";
import { CopyButton } from "@/components/ui";
import { SocialLinks } from "@/components/social-icon";
import { MusicEmbeds } from "@/components/music-embeds";
import { socialLinksFor } from "@/lib/social";
import { publicCrew } from "@/lib/crew";
import { getCurrentUser } from "@/lib/auth";
import { hypeSnapshot } from "@/lib/reactions";
import { siteIsPublished, sitePath } from "@/lib/site";
import { MusesPlayer } from "@/components/muses-player";
import { Shoutbox } from "@/components/shoutbox";
import { listChat, publicShout } from "@/lib/chat";
import { findPreset } from "@/lib/backgrounds";
import { stationTheme, stationThemeStyle } from "@/lib/themes";
import { musesEmbedCode, musesSettingsFor, musesStreamUrl } from "@/lib/muses";

export const dynamic = "force-dynamic";

async function getStation(slug: string) {
  const rows = await db().select().from(stations).where(/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(slug) ? eq(stations.id, slug) : eq(stations.slug, slug)).limit(1);
  return rows[0] ?? null;
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const st = await getStation(slug);
  if (!st) return { title: "Station not found" };
  return {
    title: st.name,
    description: st.tagline || `Listen live to ${st.name} — powered by LetsStreamIt.`,
  };
}

function TuneInRow({
  label,
  value,
  href,
  mono = true,
}: {
  label: string;
  value: string;
  /** When set, the row gets an Open button — a real tune-in link, not just copy. */
  href?: string;
  mono?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-3 border-t border-edge py-3 first:border-t-0">
      <div className="min-w-0">
        <div className="text-[11px] font-semibold uppercase tracking-wider text-muted">{label}</div>
        <div className={`mt-0.5 truncate text-sm text-foreground ${mono ? "font-mono" : ""}`}>{value}</div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {href ? (
          <a
            href={href}
            target="_blank"
            rel="noreferrer"
            className="rounded-lg border border-edge px-3 py-1 text-xs font-semibold text-muted transition hover:border-edge-strong hover:text-foreground"
          >
            Open
          </a>
        ) : null}
        <CopyButton value={value} />
      </div>
    </div>
  );
}

export default async function StationLandingPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const st = await getStation(slug);
  if (!st) notFound();

  const now = await getNowPlaying(st);
  const video = st.kind === "video" ? await videoStatus(st.streamKey, st.engine) : null;
  const h = await headers();
  const host = h.get("x-forwarded-host") || h.get("host") || "localhost";
  const proto = h.get("x-forwarded-proto") || "http";
  const origin = `${proto}://${host}`;
  const bareHost = await publicHost(host);

  // One source of truth for every way into this station — the same links the
  // public tune-in API publishes, so the page can never drift from it.
  const tune = await tuneInFor(st, { origin, bareHost, probeTls: true });
  const httpsUrl = tune.streamUrl;
  const directUrl = tune.directUrl;
  const tlsUrl = tune.tlsUrl;
  const hlsAudio = st.kind === "audio" && st.engine === "hls";
  const embedCode = tune.embedCode;

  // `theme.vars` drives every token-based colour on this page; the station's
  // raw accent is still used for the decorative monogram and glow.
  const rawAccent = st.accent || "#ff6a1a";
  const theme = stationTheme(st.theme, st.accent);
  const accent = theme.ramps.accent;
  const socialLinks = socialLinksFor(st);
  const crew = await publicCrew(st.id);
  // Where this station's audience is, in the same shape the dashboard's map
  // uses (src/lib/listener-map.ts). Read on the server: the public page is a
  // document rather than a poller, so it needs no extra API door and no session.
  const listenerMap = await listenerMapData(st, 24);
  // Everything the hype button needs for its first paint (it polls afterwards).
  const user = await getCurrentUser();
  const hype = await hypeSnapshot({
    stationId: st.id,
    nowPlayingTitle: now.title,
    userId: user?.id ?? null,
    days: 7,
  });
  // Only link out to the DJ website once the owner has published one — a draft
  // is not discoverable, so the landing page must not advertise it either.
  const djSite = await siteIsPublished(st.id);
  const muses = musesSettingsFor(st);
  const musesCode = musesEmbedCode({
    streamUrl: musesStreamUrl(origin, st.id),
    title: st.name,
    settings: muses,
  });
  const initial = (st.name.trim()[0] || "S").toUpperCase();
  const preset = findPreset(st.backgroundPreset);

  return (
    // The station's own preset (or its accent ramp when none is chosen) is
    // applied to this subtree, so every token-based colour below — and the
    // bespoke gradient layers — follow the owner's palette.
    <div
      className="relative min-h-[100svh] overflow-hidden bg-background text-foreground"
      style={stationThemeStyle(theme)}
    >
      {/* Background layer: Uploaded image OR DJ preset OR radiant accent fallback */}
      <div
        className="absolute inset-0 bg-cover bg-center transition-all duration-700"
        style={
          st.backgroundPath
            ? { backgroundImage: `url("/api/stations/${st.id}/asset/background")` }
            : preset
            ? { backgroundImage: preset.css }
            : {
                background: `radial-gradient(1200px 600px at 20% -10%, color-mix(in srgb, var(--ember-500) 20%, transparent), transparent 60%), radial-gradient(900px 500px at 110% 20%, color-mix(in srgb, var(--flame-500) 13%, transparent), transparent 55%), linear-gradient(180deg, ${theme.surfaces.raised} 0%, ${theme.surfaces.background} 100%)`,
              }
        }
      />
      {/* Palette-tinted veil: subtle when a preset/image provides the mood,
          deepening toward the footer. Mixed from the station's own background
          so it darkens on dark presets and lightens on light ones. */}
      <div
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            "linear-gradient(180deg, color-mix(in srgb, var(--background) 55%, transparent) 0%, color-mix(in srgb, var(--background) 45%, transparent) 50%, color-mix(in srgb, var(--background) 95%, transparent) 100%)",
        }}
      />

      <div className="relative mx-auto flex min-h-[100svh] max-w-3xl flex-col items-center justify-center px-6 py-14 text-center">
        {/* Profile image */}
        {st.logoPath ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={`/api/stations/${st.id}/asset/logo`}
            alt={`${st.name} profile image`}
            className="h-24 w-24 rounded-2xl object-cover shadow-2xl ring-1 ring-white/20"
          />
        ) : (
          <div
            className="grid h-24 w-24 place-items-center rounded-2xl text-4xl font-black text-black shadow-2xl"
            style={{ backgroundColor: rawAccent }}
          >
            {initial}
          </div>
        )}

        <div className="mt-5 inline-flex items-center gap-2 rounded-full border border-edge bg-panel/60 px-3 py-1 text-[11px] font-bold uppercase tracking-[0.2em] backdrop-blur">
          <span
            className={`inline-block h-2 w-2 rounded-full ${now.online ? "animate-pulse" : ""}`}
            style={{ backgroundColor: now.online ? "var(--on-air)" : "var(--muted)" }}
          />
          <span style={{ color: now.online ? "var(--on-air)" : "var(--muted)" }}>
            {now.online ? "On air" : "Offline"}
          </span>
        </div>

        <h1 className="mt-4 break-words text-4xl font-black tracking-tight text-foreground sm:text-5xl">{st.name}</h1>
        {st.tagline ? (
          <p className="mt-3 max-w-lg text-base text-muted">{st.tagline}</p>
        ) : null}

        <div className="mt-8 w-full">
          {st.kind === "video" ? (
            <VideoPlayer
              stationId={st.id}
              accent={accent}
              initialLive={!!video?.live}
              className="mx-auto max-w-3xl"
            />
          ) : (
            <RadioPlayer
              stationId={st.id}
              accent={accent}
              initialTitle={now.title}
              initialListeners={now.listeners}
              initialOnline={now.online}
              hls={hlsAudio}
            />
          )}
        </div>

        {/* Quick links: live card, requests & tips; plus history */}
        <div className="mt-4 flex flex-wrap gap-2">
          <Link
            href={`/s/${st.slug || st.id}/now-playing`}
            className="rounded-full border border-edge px-4 py-1.5 text-sm font-semibold text-muted transition hover:border-edge-strong hover:text-foreground"
          >
            Now playing · request a song
          </Link>
          <Link
            href={`/s/${st.slug || st.id}/history`}
            className="rounded-full border border-edge px-4 py-1.5 text-sm font-semibold text-muted transition hover:border-edge-strong hover:text-foreground"
          >
            Recently played
          </Link>
          <Link
            href={`/s/${st.slug || st.id}/charts`}
            className="rounded-full border border-edge px-4 py-1.5 text-sm font-semibold text-muted transition hover:border-edge-strong hover:text-foreground"
          >
            Charts &amp; hype
          </Link>
          <Link
            href={`/s/${st.slug || st.id}/status`}
            className="rounded-full border border-edge px-4 py-1.5 text-sm font-semibold text-muted transition hover:border-edge-strong hover:text-foreground"
          >
            Uptime &amp; status
          </Link>
          {djSite ? (
            <Link
              href={sitePath(st)}
              className="rounded-full border border-edge px-4 py-1.5 text-sm font-semibold text-muted transition hover:border-edge-strong hover:text-foreground"
            >
              DJ website
            </Link>
          ) : null}
        </div>

        <LivePolls stationId={st.id} />

        {/* Listener hype — one tap on the track that is on air right now;
            feeds the station charts and the owner's Fans tab. */}
        <TrackHype
          stationId={st.id}
          slug={st.slug || st.id}
          initial={{ ...hype, signedIn: Boolean(user) }}
          className="mt-4 w-full"
        />

        {/* Rotation feedback — like, skip or dislike the track on air; the
            AutoDJ moves liked tracks up and skipped ones down. Audio stations
            only: a video stream has no AutoDJ rotation to steer. */}
        {st.kind !== "video" ? (
          <TrackFeedback
            stationId={st.id}
            initialTitle={now.online ? now.title : null}
            className="mt-4 w-full"
          />
        ) : null}

        {/* Listener shoutbox (Tier 3) — only when the owner switched it on. The
            first paint is server-rendered from the same visible-only read the
            poll uses, so the box is never briefly empty on a slow connection. */}
        {st.chatEnabled ? (
          <Shoutbox
            stationId={st.id}
            initial={{
              enabled: true,
              moderation: st.chatModeration === "off" ? "off" : "all",
              slowMode: st.chatSlowMode,
              canManage: Boolean(user && (user.role === "admin" || user.id === st.userId)),
              signedIn: Boolean(user),
              messages: (await listChat(st.id)).map((row) => publicShout(row)),
            }}
          />
        ) : null}

        {/* Muses Radio Player — shown when the station owner enabled it */}
        {muses.enabled ? (
          <div className="mt-8 w-full rounded-2xl border border-edge bg-panel/70 p-5 text-left backdrop-blur-md">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-bold uppercase tracking-wider text-muted">
                  Muses player
                </h2>
                <p className="mt-1 text-xs text-muted">
                  Powered by Muses Radio Player — grab this code for your own website.
                </p>
              </div>
              <CopyButton value={musesCode} label="Copy embed code" />
            </div>
            <div className="mt-4 flex justify-center">
              <MusesPlayer
                streamUrl={musesStreamUrl(origin, st.id)}
                title={st.name}
                settings={muses}
              />
            </div>
          </div>
        ) : null}

        {/* Last.fm artist info for the on-air song */}
        <LastfmCard stationId={st.id} accent={accent} dark className="mt-6 w-full" />

        {/* MusicBrainz release facts + LRCLIB lyrics for the on-air track.
            Both are keyless, so this is the metadata every station gets. */}
        <TrackInfoCard stationId={st.id} accent={accent} dark className="mt-6 w-full" />

        {/* Song recognition (Shazam / AudD): identify what is playing from the
            audio itself, for stations whose metadata is missing or wrong. It
            sits under LRCLIB's lyrics and credits, not above them. */}
        <SongIdCard
          stationId={st.id}
          accent={accent}
          dark
          canConfigure={user?.role === "admin" || user?.id === st.userId}
          className="mt-6 w-full"
        />

        {/* Tune-in links */}
        <div className="mt-8 w-full rounded-2xl border border-edge bg-panel/70 p-5 text-left backdrop-blur-md">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-sm font-bold uppercase tracking-wider text-muted">Tune in</h2>
            <span className="text-[11px] uppercase tracking-wider text-muted">
              {engineLabel(st.engine)} · {st.maxListeners} slots
            </span>
          </div>
          <TuneInRow
            label={hlsAudio ? "HLS audio stream (works everywhere)" : "HTTPS stream (works everywhere)"}
            value={httpsUrl}
            href={httpsUrl}
          />
          {tlsUrl ? <TuneInRow label="Direct TLS stream" value={tlsUrl} href={tlsUrl} /> : null}
          {!hlsAudio ? (
            <TuneInRow
              label={`Direct stream (${engineLabel(st.engine)})`}
              value={directUrl}
              href={directUrl}
            />
          ) : null}
          <TuneInRow
            label="Playlist for VLC, Winamp, iTunes"
            value={tune.playlistUrl}
            href={tune.playlistUrl}
          />
          <TuneInRow label="Tune-in API (JSON)" value={tune.apiUrl} href={tune.apiUrl} />
          <TuneInRow label="Embed on your site" value={embedCode} />
          <p className="mt-3 text-[11px] leading-relaxed text-muted">
            Everything above is also available as JSON at{" "}
            <a href={tune.apiUrl} className="underline hover:text-foreground">
              {tune.apiUrl}
            </a>{" "}
            — or grab every station on this panel from{" "}
            <a href={`${origin}/api/tune-in`} className="underline hover:text-foreground">
              /api/tune-in
            </a>
            .
          </p>
        </div>

        {/* Where the audience is, for visitors: the same map the station's
            dashboard shows, and only when there is something to show — a station
            whose panel has no geo proxy gets no empty world map here. */}
        {listenerMap.countries.length > 0 ? (
          <div className="mt-8 w-full rounded-2xl border border-edge bg-panel/70 p-5 text-left backdrop-blur-md">
            <div className="mb-2 flex items-center justify-between">
              <h2 className="text-sm font-bold uppercase tracking-wider text-muted">
                Listeners map
              </h2>
              <span className="text-[11px] uppercase tracking-wider text-muted">
                last 24 hours
              </span>
            </div>
            <ListenerMapView data={listenerMap} variant="public" />
          </div>
        ) : null}

        {/* Integrations (features 6, 8, 10, 11, 12): newsletter, merch, the
            call-in number, artist news and the support widget. Each block is
            absent until its service is configured. */}
        <StationIntegrations stationId={st.id} stationName={st.name} nowPlayingTitle={now.title} />

        {/* The DJ crew behind the station (only names the owner gave) */}
        {crew.length > 0 ? (
          <div className="mt-8 w-full rounded-2xl border border-edge bg-panel/70 p-5 text-left backdrop-blur-md">
            <h2 className="text-sm font-bold uppercase tracking-wider text-muted">The crew</h2>
            <div className="mt-3 flex flex-wrap gap-2">
              {crew.map((c, i) => (
                <span
                  key={`${c.name}-${i}`}
                  className="rounded-full border border-edge px-3 py-1 text-sm text-foreground"
                >
                  {c.name}
                </span>
              ))}
            </div>
          </div>
        ) : null}

        {/* SoundCloud & Mixcloud (features 14/15), each platform's own official
            player. Renders nothing until the owner links an account. */}
        <MusicEmbeds station={st} className="mt-8 w-full" />

        {/* Social & website links */}
        {socialLinks.length > 0 ? (
          <SocialLinks links={socialLinks} className="mt-8 w-full" />
        ) : null}

        <div className="mt-8 flex items-center gap-4 text-xs text-muted">
          {st.kind === "video" ? (
            <span>
              {video?.viewers ?? 0} watching right now
            </span>
          ) : typeof now.listeners === "number" ? (
            <span>{now.listeners} listener{now.listeners === 1 ? "" : "s"} right now</span>
          ) : null}
          <Link href="/" className="hover:text-foreground">
            Powered by <span style={{ color: "var(--ember-500)" }}>LetsStreamIt</span>
          </Link>
        </div>
      </div>
    </div>
  );
}
