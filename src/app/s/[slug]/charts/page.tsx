import Link from "next/link";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { getCurrentUser } from "@/lib/auth";
import { getNowPlaying } from "@/lib/nowplaying";
import { hypeSnapshot, hypeTotals, hypedBoard, playedBoard } from "@/lib/reactions";
import { HYPE_WINDOWS, mergeBoards } from "@/lib/hype";
import { stationTheme, stationThemeStyle } from "@/lib/themes";
import { TrackHype } from "@/components/track-hype";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const rows = await db().select({ name: stations.name }).from(stations).where(eq(stations.slug, slug)).limit(1);
  return {
    title: rows[0] ? `${rows[0].name} — charts` : "Station charts",
    description: "What this station plays most, and what listeners are hyping.",
  };
}

/**
 * Public charts (listener hype).
 *
 * Two boards per window, joined on the normalised track key by mergeBoards:
 * "played" is what the AutoDJ chose, "hyped" is what the people asked for.
 * They are deliberately shown side by side — a song can top one and not the
 * other, and that difference is the interesting part.
 */
export default async function ChartsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const rows = await db().select().from(stations).where(eq(stations.slug, slug)).limit(1);
  const st = rows[0];
  if (!st) notFound();

  const theme = stationTheme(st.theme, st.accent, "panel");

  // The hype button is seeded from the server so it renders the real track and
  // counts on the first pass; it polls for changes from there.
  const [user, now] = await Promise.all([getCurrentUser(), getNowPlaying(st)]);
  const hype = await hypeSnapshot({
    stationId: st.id,
    nowPlayingTitle: now.title,
    userId: user?.id ?? null,
    days: 7,
  });

  const boards = await Promise.all(
    HYPE_WINDOWS.map(async (window) => {
      const [plays, hypes, totals] = await Promise.all([
        playedBoard(st.id, window.days, 25),
        hypedBoard(st.id, window.days, 25),
        hypeTotals(st.id, window.days),
      ]);
      return { window, rows: mergeBoards(plays, hypes, 20), totals };
    })
  );

  const back = `/s/${st.slug || st.id}`;

  return (
    <div className="space-y-6" style={stationThemeStyle(theme)}>
      <header>
        <span className="badge badge-ember">Charts</span>
        <h1 className="mt-3 text-3xl font-bold tracking-tight">{st.name} — what&apos;s hot</h1>
        <p className="mt-1 text-muted">
          {st.tagline || "The tracks this station plays most, and the ones listeners hype."}
        </p>
      </header>

      <TrackHype
        stationId={st.id}
        slug={st.slug || st.id}
        initial={{ ...hype, signedIn: Boolean(user) }}
      />

      <p className="text-sm text-muted">
        <strong className="font-semibold text-foreground">Played</strong> counts airings from the
        station&apos;s own history.{" "}
        <strong className="font-semibold text-foreground">Hyped</strong> counts listeners — one
        hype each per track, so the number is people, not taps.
      </p>

      {boards.map(({ window, rows: board, totals }) => (
        <section key={window.key} className="card p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-bold">{window.label}</h2>
            <span className="text-xs uppercase tracking-widest text-muted">
              {totals.hypes} {totals.hypes === 1 ? "hype" : "hypes"} · {totals.listeners}{" "}
              {totals.listeners === 1 ? "listener" : "listeners"}
            </span>
          </div>

          {board.length === 0 ? (
            <p className="mt-3 text-sm text-muted">
              Nothing tracked in this window yet — play a few songs and hype what you like.
            </p>
          ) : (
            <div className="mt-4 overflow-x-auto">
              <table className="data w-full">
                <thead>
                  <tr>
                    <th className="w-10">#</th>
                    <th>Track</th>
                    <th className="w-24 text-right">Played</th>
                    <th className="w-24 text-right">Hyped</th>
                  </tr>
                </thead>
                <tbody>
                  {board.map((row, i) => (
                    <tr key={row.trackKey}>
                      <td className="tabular-nums text-muted">{i + 1}</td>
                      <td>
                        <div className="flex items-center gap-2">
                          {i === 0 && row.hypes > 0 ? (
                            <span className="badge badge-ember" aria-label="Most hyped">
                              ♥
                            </span>
                          ) : null}
                          <div className="min-w-0">
                            <div className="truncate font-semibold">{row.title || "—"}</div>
                            {row.artist ? (
                              <div className="truncate text-sm text-muted">{row.artist}</div>
                            ) : null}
                          </div>
                        </div>
                      </td>
                      <td className="text-right tabular-nums">{row.plays}</td>
                      <td className="text-right tabular-nums">{row.hypes}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ))}

      <div className="flex flex-wrap gap-3">
        <Link className="btn btn-primary" href={back}>
          ← Back to the station
        </Link>
        <Link className="btn btn-ghost" href={`${back}/history`}>
          Recently played
        </Link>
        <a className="btn btn-ghost" href={`/api/stations/${st.id}/reactions?days=7`}>
          Charts as JSON
        </a>
      </div>
    </div>
  );
}
