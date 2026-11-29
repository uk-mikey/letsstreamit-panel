import Link from "next/link";
import { findPreset } from "@/lib/backgrounds";
import { stationTheme, stationThemeStyle } from "@/lib/themes";
import { CopyButton } from "@/components/ui";
import { RadioPlayer } from "@/components/radio-player";
import { LivePolls } from "@/components/live-polls";
import { VideoPlayer } from "@/components/video-player";
import { SiteDownloads } from "@/components/site-downloads";
import { getNowPlaying } from "@/lib/nowplaying";
import { videoStatus } from "@/lib/video";
import { tuneInFor } from "@/lib/tune-in";
import { publicHost } from "@/lib/settings";
import { getCurrentUser } from "@/lib/auth";
import { formatBytes } from "@/lib/media-guard";
import { listDownloads, toDownloadView } from "@/lib/downloads";
import { headers } from "next/headers";
import {
  DOWNLOAD_PREVIEW,
  EPISODE_PREVIEW,
  MAX_DOWNLOAD_BYTES,
  SCHEDULE_PREVIEW,
  fmtDuration,
  hostnameOf,
  paragraphs,
  parseGenres,
  playableEpisodes,
  readingMinutes,
  siteNav,
  sitePath,
  type SiteDoc,
  type SitePage,
} from "@/lib/site";
// The automatic sections read the station's own data. Both modules are
// server-only and this is a server component, so "automatic" costs nothing at
// save time: a show moved in the dashboard, or a recording that finishes after
// the last save, is on the site the next time it is rendered.
import { listRecordings, type RecordingRow } from "@/lib/recordings";
import {
  DAY_NAMES,
  currentShow,
  fmtMinute,
  startsInLabel,
  stationShows,
  upcomingShows,
  type ShowWithDj,
} from "@/lib/schedule";
import type { StationRow } from "@/lib/types";

/**
 * The public shell of a station's DJ website (src/lib/site.ts).
 *
 * One component for both routes — the home view (/s/<slug>/site) and a custom
 * page (/s/<slug>/site/<page>) — because the chrome must not drift between
 * them: same nav, same palette, same "Listen live" door back to the station's
 * own page. `activePage` is what tells them apart (null = home).
 *
 * Everything here is *rendered from the station's own theme* (stationTheme +
 * stationThemeStyle), so the DJ website looks like the station's landing page
 * instead of a second, unrelated design. No user copy is ever rendered as HTML:
 * bodies are split into paragraphs and drawn as text, which is why a bio cannot
 * inject markup.
 */
export async function DjSite({
  station,
  doc,
  activePage,
}: {
  station: StationRow;
  doc: SiteDoc;
  activePage: SitePage | null;
}) {
  const root = sitePath(station);
  const stationPath = `/s/${station.slug || station.id}`;
  const theme = stationTheme(station.theme, station.accent);
  const accent = theme.ramps.accent;
  const nav = siteNav(root, doc.pages, activePage?.slug ?? null);
  const genres = parseGenres(doc.site.genres);
  const about = paragraphs(doc.site.about);
  const preset = findPreset(station.backgroundPreset);
  const initial = (station.name.trim()[0] || "S").toUpperCase();
  const updatedAt = doc.site.updatedAt
    ? new Date(doc.site.updatedAt).toLocaleDateString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
      })
    : null;

  const headline = doc.site.headline || station.name;
  const intro = doc.site.intro || station.tagline;
  const minutes = activePage ? readingMinutes(activePage.body) : 0;

  // Automatic sections: only the ones the owner left on are read at all, and
  // the older of the two queries never runs on a custom page (the sections are
  // part of the home view).
  const onHome = !activePage;
  const [shows, recorded] = await Promise.all([
    onHome && doc.site.showSchedule
      ? stationShows(station.id)
      : Promise.resolve<ShowWithDj[]>([]),
    onHome && doc.site.showEpisodes
      ? listRecordings(station.id, EPISODE_PREVIEW + 3)
      : Promise.resolve<RecordingRow[]>([]),
  ]);
  const onAir = currentShow(shows);
  const upcoming = upcomingShows(shows, new Date(), SCHEDULE_PREVIEW);
  const episodes = playableEpisodes(recorded, EPISODE_PREVIEW);

  // The player, the tune-in links and the two live sections. `headers()` is
  // read here (rather than passed down) so both site routes describe the station
  // the same way, and the TLS listener is not probed on every page view.
  const h = await headers();
  const host = h.get("x-forwarded-host") || h.get("host") || "localhost";
  const proto = h.get("x-forwarded-proto") || "http";
  const origin = `${proto}://${host}`;
  const bareHost = await publicHost(host);
  const tune = await tuneInFor(station, { origin, bareHost, probeTls: false });
  const now = await getNowPlaying(station);
  const video = station.kind === "video" ? await videoStatus(station.streamKey, station.engine) : null;
  const user = await getCurrentUser();
  const mixes =
    onHome && doc.site.showDownloads
      ? (await listDownloads(station.id, { limit: DOWNLOAD_PREVIEW })).map(toDownloadView)
      : [];

  return (
    <div
      className="relative min-h-[100svh] overflow-hidden bg-background text-foreground"
      style={stationThemeStyle(theme)}
    >
      {/* Same background recipe as the landing page: the owner's uploaded image,
          else their DJ preset, else a gradient mixed from the accent ramp — so
          the two pages never look like different products. */}
      <div
        className="absolute inset-0 bg-cover bg-center"
        style={
          station.backgroundPath
            ? { backgroundImage: `url("/api/stations/${station.id}/asset/background")` }
            : preset
            ? { backgroundImage: preset.css }
            : {
                background: `radial-gradient(1100px 560px at 15% -10%, color-mix(in srgb, var(--ember-500) 20%, transparent), transparent 60%), radial-gradient(900px 480px at 110% 15%, color-mix(in srgb, var(--flame-500) 12%, transparent), transparent 55%), linear-gradient(180deg, ${theme.surfaces.raised} 0%, ${theme.surfaces.background} 100%)`,
              }
        }
      />
      <div
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            "linear-gradient(180deg, color-mix(in srgb, var(--background) 60%, transparent) 0%, color-mix(in srgb, var(--background) 50%, transparent) 45%, color-mix(in srgb, var(--background) 96%, transparent) 100%)",
        }}
      />

      <div className="relative mx-auto max-w-4xl px-6 py-10">
        {/* Masthead: identity, the site's own nav, and the one action that
            matters on a DJ website — listening to the station. */}
        <header className="flex flex-wrap items-center justify-between gap-4">
          <Link href={stationPath} className="flex items-center gap-3">
            {station.logoPath ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={`/api/stations/${station.id}/asset/logo`}
                alt={`${station.name} profile image`}
                className="h-12 w-12 rounded-xl object-cover ring-1 ring-white/20"
              />
            ) : (
              <span
                className="grid h-12 w-12 place-items-center rounded-xl text-xl font-black text-black"
                style={{ backgroundColor: accent }}
              >
                {initial}
              </span>
            )}
            <span className="min-w-0">
              <span className="block truncate text-lg font-bold tracking-tight">{station.name}</span>
              <span className="block text-[11px] font-semibold uppercase tracking-[0.18em] text-muted">
                DJ website
              </span>
            </span>
          </Link>

          <Link href={stationPath} className="btn btn-primary">
            Listen live ↗
          </Link>
        </header>

        <nav
          aria-label="DJ website sections"
          className="mt-6 flex flex-wrap gap-1 rounded-xl border border-edge bg-raised/80 p-1 backdrop-blur"
        >
          {nav.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              aria-current={item.active ? "page" : undefined}
              className={`whitespace-nowrap rounded-lg px-3.5 py-1.5 text-sm font-semibold transition-colors ${
                item.active
                  ? "bg-panel text-foreground"
                  : "text-muted hover:bg-panel/60 hover:text-foreground"
              }`}
            >
              {item.label}
            </Link>
          ))}
        </nav>

        <main className="mt-8">
          {activePage ? (
            <article className="rounded-2xl border border-edge bg-panel/75 p-6 backdrop-blur-md sm:p-8">
              <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-muted">
                {station.name}
              </p>
              <h1 className="mt-2 break-words text-3xl font-black tracking-tight sm:text-4xl">
                {activePage.title}
              </h1>
              {minutes > 0 ? (
                <p className="mt-2 text-xs text-muted">{minutes} min read</p>
              ) : null}
              <div className="mt-6 space-y-4">
                {paragraphs(activePage.body).length > 0 ? (
                  paragraphs(activePage.body).map((para, i) => (
                    <p key={i} className="whitespace-pre-line leading-relaxed text-muted">
                      {para}
                    </p>
                  ))
                ) : (
                  <p className="text-sm italic text-muted">This page has no copy yet.</p>
                )}
              </div>
            </article>
          ) : (
            <>
              {/* Hero — the owner's headline, or the station's name when they
                  have not written one, so a published-but-unwritten site still
                  reads as a real page. */}
              <section>
                <h1 className="break-words text-4xl font-black tracking-tight sm:text-5xl">
                  {headline}
                </h1>
                {intro ? <p className="mt-3 max-w-2xl text-lg text-muted">{intro}</p> : null}
                {genres.length > 0 ? (
                  <div className="mt-5 flex flex-wrap gap-2">
                    {genres.map((genre) => (
                      <span
                        key={genre}
                        className="rounded-full border border-edge bg-panel/70 px-3 py-1 text-xs font-semibold text-muted"
                      >
                        {genre}
                      </span>
                    ))}
                  </div>
                ) : null}
              </section>

              {/* Listen — the station's own player plus every tune-in link. The
                  one part of the page that is always there: a DJ site that
                  cannot be listened to is a leaflet. */}
              <section className="mt-8">
                {station.kind === "video" ? (
                  <VideoPlayer
                    stationId={station.id}
                    accent={accent}
                    initialLive={!!video?.live}
                    className="mx-auto max-w-3xl"
                  />
                ) : (
                  <RadioPlayer
                    stationId={station.id}
                    accent={accent}
                    initialTitle={now.title}
                    initialListeners={now.listeners}
                    initialOnline={now.online}
                    hls={station.kind === "audio" && station.engine === "hls"}
                  />
                )}

                <div className="mt-4 rounded-2xl border border-edge bg-panel/75 p-5 backdrop-blur-md">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-sm font-bold uppercase tracking-wider text-muted">
                      Tune in
                    </h2>
                    <span className="text-[11px] uppercase tracking-wider text-muted">
                      {station.engine} · {station.maxListeners} slots
                    </span>
                  </div>
                  <ul className="mt-3">
                    {tune.links.map((link) => (
                      <li
                        key={link.url}
                        className="flex flex-wrap items-center justify-between gap-2 border-t border-edge py-2.5 first:border-t-0 first:pt-0"
                      >
                        <span className="min-w-0">
                          <span className="block text-[11px] font-semibold uppercase tracking-wider text-muted">
                            {link.label}
                          </span>
                          <span className="mt-0.5 block truncate font-mono text-xs text-foreground">
                            {link.url}
                          </span>
                        </span>
                        <span className="flex shrink-0 items-center gap-2">
                          <a
                            href={link.url}
                            target="_blank"
                            rel="noreferrer"
                            className="rounded-lg border border-edge px-3 py-1 text-xs font-semibold text-muted transition hover:border-edge-strong hover:text-foreground"
                          >
                            Open
                          </a>
                          <CopyButton value={link.url} />
                        </span>
                      </li>
                    ))}
                  </ul>
                  <p className="mt-3 text-[11px] leading-relaxed text-muted">
                    Every station on this panel:{" "}
                    <a href={`${origin}/api/tune-in`} className="underline hover:text-foreground">
                      {origin}/api/tune-in
                    </a>
                  </p>
                </div>
              </section>

              {/* Schedule — appears by itself once the owner has added shows on
                  the Schedule tab; hidden while the station has none. */}
              {doc.site.showSchedule && upcoming.length > 0 ? (
                <section className="mt-8 rounded-2xl border border-edge bg-panel/75 p-6 backdrop-blur-md">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-sm font-bold uppercase tracking-wider text-muted">
                      Schedule
                    </h2>
                    <a
                      href={`/api/stations/${station.id}/schedule.ics`}
                      className="text-xs text-muted underline decoration-dotted hover:text-foreground"
                    >
                      Subscribe to the calendar (.ics)
                    </a>
                  </div>
                  {onAir ? (
                    <p className="mt-3 text-sm text-foreground">
                      <span className="badge badge-live">On air</span>{" "}
                      <span className="font-semibold">{onAir.title}</span>
                      {onAir.djName ? <span className="text-muted"> · {onAir.djName}</span> : null}{" "}
                      <span className="text-muted">until {fmtMinute(onAir.endMinute)}</span>
                    </p>
                  ) : null}
                  <ul className="mt-4">
                    {upcoming.map(({ show, daysAhead }) => (
                      <li
                        key={show.id}
                        className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-t border-edge py-2.5 first:border-t-0 first:pt-0"
                      >
                        <span className="text-sm font-semibold text-foreground">
                          {show.title}
                          {show.djName ? (
                            <span className="text-muted"> · {show.djName}</span>
                          ) : null}
                        </span>
                        <span className="text-xs text-muted">
                          {DAY_NAMES[show.dayOfWeek]} {fmtMinute(show.startMinute)}–
                          {fmtMinute(show.endMinute)} · {startsInLabel(daysAhead)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}

              {/* Latest episodes — the newest finished recordings, with players.
                  A broadcast still being recorded is not an episode yet, so it
                  is not listed here. */}
              {doc.site.showEpisodes && episodes.length > 0 ? (
                <section className="mt-8 rounded-2xl border border-edge bg-panel/75 p-6 backdrop-blur-md">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-sm font-bold uppercase tracking-wider text-muted">
                      Latest episodes
                    </h2>
                    <Link
                      href={`${stationPath}/episodes`}
                      className="text-xs text-muted underline decoration-dotted hover:text-foreground"
                    >
                      All episodes ↗
                    </Link>
                  </div>
                  <ul className="mt-4">
                    {episodes.map((rec) => (
                      <li
                        key={rec.id}
                        className="border-t border-edge py-4 first:border-t-0 first:pt-0"
                      >
                        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                          <span className="text-sm font-semibold text-foreground">
                            {rec.title}
                          </span>
                          <span className="text-xs text-muted">
                            {new Date(rec.createdAt).toLocaleDateString(undefined, {
                              year: "numeric",
                              month: "short",
                              day: "numeric",
                            })}
                            {fmtDuration(rec.durationSecs)
                              ? ` · ${fmtDuration(rec.durationSecs)}`
                              : ""}
                          </span>
                        </div>
                        {rec.summary ? (
                          <p className="mt-1 text-xs text-muted">{rec.summary.slice(0, 260)}</p>
                        ) : null}
                        <audio
                          className="mt-3 w-full"
                          controls
                          preload="none"
                          src={`/api/stations/${station.id}/audio/recording/${rec.id}`}
                        />
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}

              {about.length > 0 ? (
                <section className="mt-8 rounded-2xl border border-edge bg-panel/75 p-6 backdrop-blur-md">
                  <h2 className="text-sm font-bold uppercase tracking-wider text-muted">About</h2>
                  <div className="mt-4 space-y-4">
                    {about.map((para, i) => (
                      <p key={i} className="whitespace-pre-line leading-relaxed text-muted">
                        {para}
                      </p>
                    ))}
                  </div>
                </section>
              ) : null}

              {doc.site.links.length > 0 ? (
                <section className="mt-8">
                  <h2 className="text-sm font-bold uppercase tracking-wider text-muted">Links</h2>
                  <div className="mt-4 grid gap-3 sm:grid-cols-2">
                    {doc.site.links.map((link) => (
                      <a
                        key={link.url}
                        href={link.url}
                        target="_blank"
                        rel="noreferrer nofollow"
                        className="group flex items-center justify-between gap-3 rounded-xl border border-edge bg-panel/70 px-4 py-3 transition hover:border-edge-strong"
                      >
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-semibold text-foreground">
                            {link.label}
                          </span>
                          <span className="block truncate text-xs text-muted">
                            {hostnameOf(link.url)}
                          </span>
                        </span>
                        <span
                          aria-hidden
                          className="shrink-0 text-sm text-muted transition group-hover:text-foreground"
                          style={{ color: accent }}
                        >
                          ↗
                        </span>
                      </a>
                    ))}
                  </div>
                </section>
              ) : null}

              {doc.pages.length > 0 ? (
                <section className="mt-8">
                  <h2 className="text-sm font-bold uppercase tracking-wider text-muted">Pages</h2>
                  <div className="mt-4 grid gap-3 sm:grid-cols-2">
                    {doc.pages.map((page) => (
                      <Link
                        key={page.id}
                        href={`${root}/${page.slug}`}
                        className="rounded-xl border border-edge bg-panel/70 p-4 transition hover:border-edge-strong"
                      >
                        <span className="block text-sm font-bold text-foreground">{page.title}</span>
                        <span className="mt-1 line-clamp-2 block text-xs text-muted">
                          {page.body ? paragraphs(page.body)[0] : "—"}
                        </span>
                      </Link>
                    ))}
                  </div>
                </section>
              ) : null}

              {doc.site.contactEmail || doc.site.bookingNote ? (
                <section className="mt-8 rounded-2xl border border-edge bg-panel/75 p-6 backdrop-blur-md">
                  <h2 className="text-sm font-bold uppercase tracking-wider text-muted">
                    Booking &amp; contact
                  </h2>
                  {doc.site.bookingNote ? (
                    <p className="mt-3 whitespace-pre-line leading-relaxed text-muted">
                      {doc.site.bookingNote}
                    </p>
                  ) : null}
                  {doc.site.contactEmail ? (
                    <a
                      href={`mailto:${doc.site.contactEmail}`}
                      className="mt-4 inline-block font-mono text-sm text-foreground underline decoration-dotted"
                    >
                      {doc.site.contactEmail}
                    </a>
                  ) : null}
                </section>
              ) : null}
              <LivePolls stationId={station.id} />

              {/* Downloads — mixes listeners uploaded, plus the upload form for
                  a signed-in visitor. Only approved (visible) rows are read, so
                  a mix the owner hid is never rendered here. */}
              {doc.site.showDownloads ? (
                <SiteDownloads
                  stationId={station.id}
                  initial={mixes}
                  signedIn={!!user}
                  maxLabel={formatBytes(MAX_DOWNLOAD_BYTES)}
                  returnTo={root}
                />
              ) : null}

            </>
          )}
        </main>

        <footer className="mt-10 flex flex-wrap items-center justify-between gap-3 border-t border-edge pt-5 text-xs text-muted">
          <span>
            {updatedAt ? `Site updated ${updatedAt} · ` : ""}
            <Link href={stationPath} className="hover:text-foreground">
              {station.name}
            </Link>
          </span>
          <span className="flex flex-wrap items-center gap-3">
            <Link href={`${stationPath}/history`} className="hover:text-foreground">
              Recently played
            </Link>
            <Link href={`${stationPath}/charts`} className="hover:text-foreground">
              Charts
            </Link>
            <span>
              Powered by <span style={{ color: "var(--ember-500)" }}>LetsStreamIt</span>
            </span>
          </span>
        </footer>
      </div>
    </div>
  );
}
