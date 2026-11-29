import type { ReactNode } from "react";
import Link from "next/link";
import { Logo } from "@/components/ui";
import { MobileMenu } from "@/components/mobile-menu";
import { FooterCredit } from "@/components/footer-credit";
import { desc, eq } from "drizzle-orm";
import { getCurrentUser } from "@/lib/auth";
import { getLanding } from "@/lib/landing";
import { setupAvailable } from "@/lib/setup";
import { backgroundCss } from "@/lib/backgrounds";
import { db } from "@/lib/db";
import { listenerStats, stations } from "@/lib/schema";
import { engineLabel } from "@/lib/engines";

export const dynamic = "force-dynamic";

/**
 * The newest capabilities, surfaced in their own band on the public page so a
 * visitor sees what the panel does today before the long feature tour. Each
 * card jumps to the matching section of /features.
 */
const SPOTLIGHT: { title: string; body: string; icon: ReactNode; href?: string }[] = [
  {
    title: "Live video · MediaMTX / SRS / Red5 Free / NGINX RTMP / Red5 Pro",
    href: "/features#engines",
    body: "Publish from OBS over RTMP to whichever ingest you pick per station. The panel checks each stream key and serves the HLS through its own HTTPS origin, so viewers never need another port. Red5 Free is open source (RTMP bridged to HLS with ffmpeg); Red5 Pro is optional with a licensed archive.",
    icon: (
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <rect x="3" y="6" width="13" height="12" rx="2" />
        <path d="m16 10 5-3v10l-5-3z" />
      </svg>
    ),
  },
  {
    title: "Song recognition · SoundHound / Shazam / AudD",
    body: "The panel samples a few seconds of a station's own stream and fingerprints it, so a stream with no — or wrong — ICY metadata still names the track, with album art and streaming links.",
    icon: (
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <path d="M9 18V5l12-2v13" />
        <circle cx="6" cy="18" r="3" />
        <circle cx="18" cy="16" r="3" />
      </svg>
    ),
  },
  {
    title: "Private station studio",
    body: "A backstage workspace for the owner and accepted crew: join the shared handover list, mark yourself ready, and trade private producer cues. Coordination only — it never switches your broadcast source. The soundcheck measures your microphone in the browser, and nothing is recorded or uploaded.",
    icon: (
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <path d="M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3z" />
        <path d="M19 11a7 7 0 0 1-14 0" />
        <path d="M12 18v3" />
        <path d="M8 21h8" />
      </svg>
    ),
  },
  {
    title: "A smarter on-air workspace",
    body: "Control the live priority queue, inspect metadata health, edit tags inside MP3s, and protect broadcasts with opt-in silence monitoring and a backup source. Listeners can save favorite tracks and share branded now-playing cards.",
    icon: (
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <circle cx="12" cy="12" r="9" />
        <path d="M3 12h18" />
        <path d="M12 3a15 15 0 0 1 4 9 15 15 0 0 1-4 9 15 15 0 0 1-4-9 15 15 0 0 1 4-9z" />
      </svg>
    ),
  },
  {
    title: "Backup & restore wizard",
    body: "Download a database snapshot, rehearse its import with rollback, then confirm restore with a safety snapshot saved first.",
    icon: (
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <path d="M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
      </svg>
    ),
  },
  {
    title: "Live audience polls",
    body: "Ask the audience, watch results update, and keep control: one open poll per station and one vote per signed-in listener.",
    icon: (
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <path d="M12 3v12" />
        <path d="m7 10 5 5 5-5" />
        <path d="M5 21h14" />
      </svg>
    ),
  },
  {
    title: "Accessible listening",
    body: "Native keyboard-friendly playback controls, clear live/replay labels and configured low-bandwidth radio options.",
    icon: (
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <circle cx="12" cy="12" r="9" />
        <path d="M10 9.5 15.5 12 10 14.5z" fill="currentColor" stroke="none" />
      </svg>
    ),
  },
  {
    title: "Plugin system",
    body: "Build the feature you want next: load your own TypeScript plugins that react to tracks, streams and listener contacts, and add their own endpoints.",
    icon: (
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <path d="M12 2v6" />
        <path d="m16.5 4.5-4.5 4.5-4.5-4.5" />
        <rect x="4" y="11" width="16" height="10" rx="2" />
        <path d="M12 15v3" />
      </svg>
    ),
  },
];

export default async function LandingPage() {
  const user = await getCurrentUser();
  const c = await getLanding();
  // Changeable landing-page background (Admin → Landing page), shown above the
  // app-wide layer so it wins on this page.
  const landingBgCss = backgroundCss(c.background);

  // Show the install wizard CTA only on a fresh server (no users yet).
  let installAvailable = false;
  try {
    installAvailable = await setupAvailable();
  } catch {
    installAvailable = false;
  }

  // The on-air desk is driven by a real station, never placeholder copy: a fresh
  // install (no stations yet) omits the whole section. Any database hiccup hides
  // it too — never show invented station names, status or listener numbers.
  let station: {
    id: string;
    name: string;
    engine: string;
    port: number;
    status: string;
  } | null = null;
  let listeners: number | null = null;
  let peak: number | null = null;
  try {
    const rows = await db()
      .select({
        id: stations.id,
        name: stations.name,
        engine: stations.engine,
        port: stations.port,
        status: stations.status,
      })
      .from(stations)
      .orderBy(desc(stations.createdAt))
      .limit(1);
    station = rows[0] ?? null;
    if (station) {
      const stat = await db()
        .select({ listeners: listenerStats.listeners, peak: listenerStats.peak })
        .from(listenerStats)
        .where(eq(listenerStats.stationId, station.id))
        .orderBy(desc(listenerStats.ts))
        .limit(1);
      listeners = stat[0]?.listeners ?? null;
      peak = stat[0]?.peak ?? null;
    }
  } catch {
    station = null;
  }

  const onAir = station?.status === "running";
  // The engine's own name, from the module that knows all of them: the two DNAS
  // generations are different servers, Icecast KH is not Icecast 2, and a
  // live-video station is served by MediaMTX, SRS, Red5 Free, Red5 Pro or NGINX RTMP.
  const engineName = station ? engineLabel(station.engine) : "";
  const menuItems = [
    ...(station ? [{ href: "/#onair", label: "On air" }] : []),
    { href: "/#new", label: "What's new" },
    { href: "/#features", label: "For DJs" },
    { href: "/#engines", label: "Engines" },
    { href: "/stations", label: "Stations" },
    { href: "/features", label: "Features" },
    { href: "/plugins", label: "Plugins" },
    // Only a server that still has no admin shows the guide — once installed it
    // is gone from the menu, the nav and the footer (the page redirects too).
    ...(installAvailable ? [{ href: "/install", label: "Install guide" }] : []),
  ];

  return (
    <div className="min-h-screen text-foreground">
      {landingBgCss ? (
        <div
          aria-hidden
          className="fixed inset-0 -z-10 bg-cover bg-center bg-no-repeat"
          style={{ backgroundImage: landingBgCss }}
        />
      ) : null}
      {/* Nav */}
      <header className="sticky top-0 z-40 border-b border-edge bg-background/80 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-y-2 px-5 py-3.5">
          <Logo />
          <nav className="flex flex-wrap items-center gap-2 sm:gap-4">
            {station ? (
              <a href="#onair" className="hidden text-sm text-muted hover:text-foreground sm:block">
                On air
              </a>
            ) : null}
            <a href="#new" className="hidden text-sm text-muted hover:text-foreground sm:block">
              What&apos;s new
            </a>
            <a href="#features" className="hidden text-sm text-muted hover:text-foreground sm:block">
              For DJs
            </a>
            <a href="#engines" className="hidden text-sm text-muted hover:text-foreground sm:block">
              Engines
            </a>
            <Link href="/stations" className="hidden text-sm text-muted hover:text-foreground sm:block">
              Stations
            </Link>
            <Link href="/features" className="hidden text-sm text-muted hover:text-foreground sm:block">
              Features
            </Link>
            <Link href="/plugins" className="hidden text-sm text-muted hover:text-foreground sm:block">
              Plugins
            </Link>
            {installAvailable ? (
              <Link href="/install" className="hidden text-sm text-muted hover:text-foreground sm:block">
                Install guide
              </Link>
            ) : null}
            {user ? (
              <span className="hidden sm:inline-flex">
                <Link href="/dashboard" className="btn btn-primary">
                  Open dashboard
                </Link>
              </span>
            ) : installAvailable ? (
              <span className="hidden sm:inline-flex">
                <Link href="/setup" className="btn btn-primary">
                  Run install wizard
                </Link>
              </span>
            ) : (
              <>
                <span className="hidden sm:inline-flex">
                  <Link href="/auth/sign-in" className="btn btn-ghost">
                    {c.ctaSecondary}
                  </Link>
                </span>
                <span className="hidden sm:inline-flex">
                  <Link href="/auth/sign-up" className="btn btn-primary">
                    Start streaming
                  </Link>
                </span>
              </>
            )}
            <MobileMenu
              below="sm"
              ariaLabel="site navigation"
              items={menuItems}
              footer={
                user ? (
                  <Link href="/dashboard" className="btn btn-primary !py-2 !text-sm">
                    Open dashboard
                  </Link>
                ) : installAvailable ? (
                  <Link href="/setup" className="btn btn-primary !py-2 !text-sm">
                    Run install wizard
                  </Link>
                ) : (
                  <>
                    <Link href="/auth/sign-in" className="btn btn-ghost !py-2 !text-sm">
                      {c.ctaSecondary}
                    </Link>
                    <Link href="/auth/sign-up" className="btn btn-primary !py-2 !text-sm">
                      Start streaming
                    </Link>
                  </>
                )
              }
            />
          </nav>
        </div>
      </header>

      {/* Hero */}
      <section className="ember-glow relative overflow-hidden">
        <div className="mx-auto max-w-6xl px-5 pb-20 pt-16 sm:pt-24">
          <div className="max-w-3xl">
            <span className="badge badge-ember mb-5">{c.badge}</span>
            <h1 className="text-4xl font-extrabold leading-[1.05] tracking-tight sm:text-6xl">
              {c.headlineTop}
              <br />
              <span className="bg-gradient-to-r from-ember-soft via-ember to-flame bg-clip-text text-transparent">
                {c.headlineAccent}
              </span>
            </h1>
            <p className="mt-5 max-w-xl text-lg leading-relaxed text-muted">{c.subhead}</p>
            <div className="mt-8 flex flex-wrap gap-3">
              {installAvailable ? (
                <Link href="/setup" className="btn btn-primary !px-6 !py-3 !text-base">
                  Run the install wizard →
                </Link>
              ) : (
                <>
                  <Link href="/auth/sign-up" className="btn btn-primary !px-6 !py-3 !text-base">
                    {c.ctaPrimary}
                  </Link>
                  <Link href="/auth/sign-in" className="btn btn-ghost !px-6 !py-3 !text-base">
                    {c.ctaSecondary}
                  </Link>
                </>
              )}
            </div>
            <p className="mt-4 text-sm text-muted">
              {installAvailable
                ? "First run: the wizard walks you through database, domain & IP, and the admin account."
                : c.ctaNote}
            </p>
            <div className="mt-6 flex flex-wrap gap-2">
              <Link
                href="/#engines"
                className="inline-flex items-center gap-2 rounded-full border border-ember/40 bg-ember/10 px-4 py-2 text-sm font-semibold text-ember transition hover:border-ember hover:bg-ember/15"
              >
                <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-ember" />
                New: live video — MediaMTX, SRS, Red5 Free, NGINX RTMP or Red5 Pro
                <span aria-hidden>→</span>
              </Link>
              <Link
                href="/features#brand"
                className="inline-flex items-center gap-2 rounded-full border border-ember/40 bg-ember/10 px-4 py-2 text-sm font-semibold text-ember transition hover:border-ember hover:bg-ember/15"
              >
                <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-ember" />
                New: identify the track on air — SoundHound, Shazam or AudD
                <span aria-hidden>→</span>
              </Link>
              <Link
                href="/plugins"
                className="inline-flex items-center gap-2 rounded-full border border-edge px-4 py-2 text-sm font-semibold text-muted transition hover:border-edge-strong hover:text-foreground"
              >
                <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-muted" />
                A plugin system for building your own features
                <span aria-hidden>→</span>
              </Link>
            </div>
          </div>

          {/* On-air desk — real station data, or nothing on a fresh install */}
          {station ? (
            <div id="onair" className="mt-14 scroll-mt-24">
              <div className="mb-4 flex items-center gap-3">
                <span className={onAir ? "badge badge-live" : "badge badge-stopped"}>
                  {onAir ? <span className="onair-dot" /> : null}
                  {onAir ? " On air" : " Off air"}
                </span>
                <span className="text-sm text-muted">{c.showTitle}</span>
              </div>
              <div className="grid gap-4 sm:grid-cols-3">
                {[
                  {
                    label: "Station",
                    value: station.name,
                    meta: `${engineName} · :${station.port}`,
                    live: false,
                  },
                  {
                    label: "Status",
                    value: onAir ? "On Air" : "Off air",
                    meta: onAir ? "Broadcasting now" : "Stream is stopped",
                    live: onAir,
                  },
                  {
                    label: "Listeners",
                    value: listeners === null ? "—" : String(listeners),
                    meta: peak === null ? "no samples yet" : `peak ${peak}`,
                    live: false,
                  },
                ].map((s) => (
                  <div key={s.label} className="card p-5">
                    <div className="text-xs font-semibold uppercase tracking-wider text-muted">
                      {s.label}
                    </div>
                    <div className="mt-2 flex items-center gap-2 text-2xl font-bold">
                      {s.live ? <span className="onair-dot" /> : null}
                      <span className={s.live ? "text-flame" : ""}>{s.value}</span>
                    </div>
                    <div className="mt-1 text-sm text-muted">{s.meta}</div>
                  </div>
                ))}
              </div>
              <p className="mt-4 max-w-2xl text-sm text-muted">{c.showLead}</p>
            </div>
          ) : null}
        </div>
      </section>

      {/* What's new — the station-website suite, surfaced ahead of the long tour */}
      <section id="new" className="ember-glow border-t border-edge bg-raised/60 backdrop-blur-sm">
        <div className="mx-auto max-w-6xl px-5 py-16">
          <div className="flex flex-wrap items-center gap-3">
            <span className="badge badge-ember">New</span>
            <h2 className="text-2xl font-bold sm:text-3xl">
              From backstage to the replay archive
            </h2>
          </div>
          <p className="mt-2 max-w-2xl text-muted">
            Coordinate your crew in the private studio, build a timezone-aware weekly lineup,
            approve presenter cover and bookmark the best replay moments — alongside your
            DJ website and listener mixes, on your own server. Live video runs on the same
            server too: OBS publishes to MediaMTX, SRS, Red5 Free, Red5 Pro or NGINX RTMP, and the panel
            serves the HLS through its own HTTPS origin. And now the panel can
            name the song itself: a few seconds of the stream are fingerprinted with SoundHound,
            Shazam or AudD, so an untagged source still shows what is playing. When the next idea
            arrives, it can become a plugin.
          </p>
          <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {SPOTLIGHT.map((s) => (
              <Link
                key={s.title}
                href={s.href ?? "/features"}
                className="card group flex flex-col p-5 transition hover:-translate-y-0.5 hover:border-ember/60"
              >
                <span className="grid h-10 w-10 place-items-center rounded-xl border border-ember/40 bg-ember/10 text-ember">
                  {s.icon}
                </span>
                <h3 className="mt-4 font-bold">{s.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-muted">{s.body}</p>
                <span className="mt-4 text-sm font-semibold text-ember opacity-0 transition group-hover:opacity-100">
                  Learn more →
                </span>
              </Link>
            ))}
          </div>
        </div>
      </section>

      {/* Engines */}
      <section id="engines" className="border-t border-edge bg-raised/70 backdrop-blur-sm">
        <div className="mx-auto max-w-6xl px-5 py-16">
          <h2 className="text-2xl font-bold sm:text-3xl">{c.enginesTitle}</h2>
          <p className="mt-2 max-w-2xl text-muted">{c.enginesLead}</p>
          <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {c.engines.map((e) => (
              <div key={e.name} className="card p-5 transition hover:border-ember/60">
                <div className="font-bold text-ember">{e.name}</div>
                <p className="mt-2 text-sm leading-relaxed text-muted">{e.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Features — for DJs */}
      <section id="features" className="border-t border-edge">
        <div className="mx-auto max-w-6xl px-5 py-16">
          <h2 className="text-2xl font-bold sm:text-3xl">{c.featuresTitle}</h2>
          <p className="mt-2 max-w-2xl text-muted">{c.featuresLead}</p>
          <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {c.features.map((f, i) => (
              <div key={f.title} className="card p-6 transition hover:border-ember/60">
                <div className="flex items-center gap-3">
                  <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full border border-ember/40 bg-ember/10 text-xs font-bold text-ember">
                    {String(i + 1).padStart(2, "0")}
                  </span>
                  <div className="h-1.5 flex-1 rounded-full bg-gradient-to-r from-ember to-flame" />
                </div>
                <h3 className="mt-4 font-bold">{f.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-muted">{f.body}</p>
              </div>
            ))}
          </div>
          <div className="mt-8">
            <Link
              href="/features"
              className="inline-flex items-center gap-2 text-sm font-semibold text-ember hover:text-ember-soft"
            >
              See the full feature tour →
            </Link>
          </div>
        </div>
      </section>

      {/* CTA */}
      <section className="border-t border-edge ember-glow">
        <div className="mx-auto max-w-6xl px-5 py-16 text-center">
          <h2 className="text-3xl font-extrabold sm:text-4xl">{c.ctaTitle}</h2>
          <p className="mx-auto mt-3 max-w-xl text-muted">{c.ctaLead}</p>
          <div className="mt-7 flex flex-wrap justify-center gap-3">
            <Link href="/auth/sign-up" className="btn btn-primary !px-6 !py-3 !text-base">
              {c.ctaButton}
            </Link>
            <Link href="/auth/sign-in" className="btn btn-ghost !px-6 !py-3 !text-base">
              {c.ctaButtonSecondary}
            </Link>
          </div>
        </div>
      </section>

      <footer className="border-t border-edge bg-raised/70 backdrop-blur-sm">
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-3 px-5 py-6 sm:flex-row sm:flex-wrap">
          <Logo size={20} />
          <p className="text-sm text-muted">
            © {new Date().getFullYear()} LetsStreamIt · {c.footerNote}
            {installAvailable ? (
              <>
                {" · "}
                <Link href="/install" className="underline decoration-edge-strong underline-offset-4 hover:text-foreground">
                  Install guide
                </Link>
              </>
            ) : null}
          </p>
          <FooterCredit />
        </div>
      </footer>
    </div>
  );
}
