import type { Metadata } from "next";
import Link from "next/link";
import { and, asc, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { listenerStats, stations } from "@/lib/schema";
import { getCurrentUser } from "@/lib/auth";
import { Logo, StatusBadge } from "@/components/ui";
import { stationTheme } from "@/lib/themes";
import { tuneInRelative } from "@/lib/tune-in";
import { engineLabel } from "@/lib/engines";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Station directory",
  description:
    "Every station that opted into this panel's public directory — live shows, genres and tune-in links.",
};

const MAX_LISTED = 60;

/**
 * Public station directory. Only stations whose owner ticked “List this
 * station” on the landing-page tab appear here (src/app/dashboard/stations/[id]/
 * branding), so a self-hosted panel never exposes someone's station by accident.
 */
export default async function StationsDirectoryPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  const { q } = await searchParams;
  const query = (q ?? "").trim().slice(0, 60);
  const [user, rows] = await Promise.all([
    getCurrentUser(),
    db()
      .select({
        id: stations.id,
        name: stations.name,
        slug: stations.slug,
        tagline: stations.tagline,
        genre: stations.genre,
        kind: stations.kind,
        engine: stations.engine,
        status: stations.status,
        autodjEnabled: stations.autodjEnabled,
        accent: stations.accent,
        theme: stations.theme,
      })
      .from(stations)
      .where(
        and(
          eq(stations.directoryOptIn, true),
          query
            ? or(
                ilike(stations.name, `%${query}%`),
                ilike(stations.genre, `%${query}%`),
                ilike(stations.tagline, `%${query}%`)
              )
            : undefined
        )
      )
      // On-air stations first, then alphabetical — a listener opening this page
      // is looking for something to listen to right now.
      .orderBy(sql`case when ${stations.status} = 'running' then 0 else 1 end`, asc(stations.name))
      .limit(MAX_LISTED),
  ]);

  // One bounded query for the newest listener count of every listed station.
  const ids = rows.map((r) => r.id);
  const listeners = new Map<string, number>();
  if (ids.length > 0) {
    const stats = await db()
      .select({
        stationId: listenerStats.stationId,
        listeners: listenerStats.listeners,
      })
      .from(listenerStats)
      .where(inArray(listenerStats.stationId, ids))
      .orderBy(desc(listenerStats.ts))
      .limit(400);
    for (const s of stats) {
      if (!listeners.has(s.stationId)) listeners.set(s.stationId, s.listeners);
    }
  }

  return (
    <div className="min-h-screen text-foreground">
      <header className="sticky top-0 z-40 border-b border-edge bg-background/80 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-y-2 px-5 py-3.5">
          <Link href="/">
            <Logo />
          </Link>
          <nav className="flex flex-wrap items-center gap-2 sm:gap-4">
            <Link href="/" className="text-sm text-muted hover:text-foreground">
              Home
            </Link>
            <Link href="/features" className="text-sm text-muted hover:text-foreground">
              Features
            </Link>
            <Link
              href={user ? "/dashboard" : "/auth/sign-in"}
              className="btn btn-primary !py-1.5 !text-sm"
            >
              {user ? "Open dashboard" : "Sign in"}
            </Link>
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-5 py-10">
        <div className="ember-glow -mx-5 rounded-3xl px-5 py-8">
          <span className="badge badge-ember">Directory</span>
          <h1 className="mt-4 text-4xl font-extrabold tracking-tight sm:text-5xl">
            Stations on this panel
          </h1>
          <p className="mt-3 max-w-2xl text-muted">
            Independent, self-hosted radio — every station below runs on its own Icecast, Shoutcast
            or liquidsoap engine with its own DJ crew. Pick one and tune in.
          </p>
        </div>

        <form method="get" className="mt-8 flex flex-wrap items-center gap-3">
          <input
            className="input max-w-sm flex-1"
            type="search"
            name="q"
            defaultValue={query}
            placeholder="Search name, genre or tagline…"
            aria-label="Search stations"
          />
          <button className="btn btn-primary">Search</button>
          {query ? (
            <Link href="/stations" className="btn btn-ghost">
              Clear
            </Link>
          ) : null}
        </form>

        {rows.length === 0 ? (
          <div className="card mt-8 p-10 text-center">
            <h2 className="text-lg font-bold">
              {query ? "No stations match that search" : "Nothing listed yet"}
            </h2>
            <p className="mx-auto mt-2 max-w-md text-sm text-muted">
              {query
                ? "Try a different name or genre."
                : "Station owners can list their station from Landing page & branding → Station directory. Once one opts in, it shows up here with its genre and live status."}
            </p>
          </div>
        ) : (
          <>
            <p className="mt-6 text-xs uppercase tracking-widest text-muted">
              {rows.length} station{rows.length === 1 ? "" : "s"}
            </p>
            <div className="mt-3 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {rows.map((st) => {
                const accent = stationTheme(st.theme, st.accent).ramps.accent;
                const live = st.status === "running";
                const count = listeners.get(st.id);
                const tune = tuneInRelative(st);
                const video = st.kind === "video";
                return (
                  <div
                    key={st.id}
                    className="card group flex flex-col gap-3 p-5 transition hover:border-edge-strong"
                  >
                    <Link
                      href={tune.page}
                      className="flex items-start justify-between gap-3"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <span
                          aria-hidden
                          className="h-9 w-9 shrink-0 rounded-xl"
                          style={{ background: `linear-gradient(135deg, ${accent}, ${accent}66)` }}
                        />
                        <div className="min-w-0">
                          <div className="truncate font-bold">{st.name}</div>
                          {st.genre ? (
                            <div className="truncate text-xs text-muted">{st.genre}</div>
                          ) : null}
                        </div>
                      </div>
                      <StatusBadge status={st.status} autodj={st.autodjEnabled} />
                    </Link>

                    <p className="line-clamp-2 min-h-[2.5rem] text-sm text-muted">
                      {st.tagline || "No tagline yet."}
                    </p>

                    <div className="mt-auto flex items-center justify-between border-t border-edge pt-3 text-xs text-muted">
                      <span className="uppercase tracking-widest">
                        {video ? "Live video" : engineLabel(st.engine)}
                      </span>
                      <span>
                        {live && typeof count === "number"
                          ? `${count} listening`
                          : live
                            ? "On air"
                            : "Off air"}
                      </span>
                    </div>

                    {/* Tune-in links: play the stream straight from the
                        directory, or open the station's own page. */}
                    <div className="flex flex-wrap gap-2">
                      {live && !video ? (
                        <a
                          href={tune.streamUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="btn btn-primary !py-1.5 !text-xs"
                        >
                          ▶ Tune in
                        </a>
                      ) : null}
                      <Link
                        href={tune.page}
                        className={`btn !py-1.5 !text-xs ${live && !video ? "btn-ghost" : "btn-primary"}`}
                      >
                        {video ? "Watch live" : "Station page"}
                      </Link>
                      {!video ? (
                        <a
                          href={tune.playlistUrl}
                          className="btn btn-ghost !py-1.5 !text-xs"
                          title="Download an .m3u playlist for VLC, Winamp or iTunes"
                        >
                          .m3u
                        </a>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}

        <p className="mt-10 text-xs text-muted">
          Listings are opt-in.{" "}
          {user ? (
            <>
              Set yours up under{" "}
              <Link href="/dashboard" className="underline hover:text-foreground">
                your stations
              </Link>{" "}
              → Landing page &amp; branding.
            </>
          ) : (
            <>
              <Link href="/auth/sign-up" className="underline hover:text-foreground">
                Create an account
              </Link>{" "}
              to put your station here.
            </>
          )}
        </p>
      </main>
    </div>
  );
}
