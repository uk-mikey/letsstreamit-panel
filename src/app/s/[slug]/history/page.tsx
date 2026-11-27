import Link from "next/link";
import { HistoryArt } from "@/components/history-art";
import { ListenerTrackTools } from "@/components/listener-track-tools";
import { eq } from "drizzle-orm";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { recentTracks, topTracks } from "@/lib/history";
import { currentShow, fmtMinute, nextShow, stationShows } from "@/lib/schedule";
import { stripeConfigured } from "@/lib/tips";
import { stationTheme, stationThemeStyle } from "@/lib/themes";

export const dynamic = "force-dynamic";

/**
 * Public track history (F4): recently played + most played, with podcast /
 * calendar / QR subscribe links and the current show.
 */
export default async function HistoryPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const rows = await db().select().from(stations).where(eq(stations.slug, slug)).limit(1);
  const st = rows[0];
  if (!st) notFound();

  const [recent, top, shows] = await Promise.all([
    recentTracks(st.id, 30),
    topTracks(st.id, 30, 10),
    stationShows(st.id),
  ]);
  const onAir = currentShow(shows);
  const upNext = nextShow(shows);
  const theme = stationTheme(st.theme, st.accent, "panel");

  return (
    <div className="space-y-6" style={stationThemeStyle(theme)}>
      <header>
        <h1 className="text-3xl font-bold tracking-tight">{st.name} — recently played</h1>
        <p className="mt-1 text-muted">{st.tagline || "Every track we play, on the record."}</p>
      </header>

      <div className="grid gap-4 sm:grid-cols-3">
        <div className="card p-5">
          <div className="text-xs font-semibold uppercase tracking-wide text-muted">On air</div>
          <div className="mt-2 font-bold">{onAir ? onAir.title : "AutoDJ rotation"}</div>
          {onAir ? <div className="text-sm text-muted">{fmtMinute(onAir.startMinute)}–{fmtMinute(onAir.endMinute)}</div> : null}
        </div>
        <div className="card p-5">
          <div className="text-xs font-semibold uppercase tracking-wide text-muted">Up next</div>
          <div className="mt-2 font-bold">{upNext ? upNext.title : "—"}</div>
          {upNext ? <div className="text-sm text-muted">{fmtMinute(upNext.startMinute)}</div> : null}
        </div>
        <div className="card p-5">
          <div className="text-xs font-semibold uppercase tracking-wide text-muted">Subscribe</div>
          <div className="mt-2 flex flex-wrap gap-2">
            <a className="btn btn-ghost !py-1 !text-xs" href={`/api/stations/${st.id}/podcast`}>Podcast RSS</a>
            <a className="btn btn-ghost !py-1 !text-xs" href={`/api/stations/${st.id}/schedule.ics`}>Calendar</a>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={`/api/stations/${st.id}/qr`} alt="QR code" className="h-9 w-9 rounded border border-edge bg-white p-0.5" />
          </div>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="card p-6">
          <h2 className="font-bold">Recently played</h2>
          <ol className="mt-3 space-y-2">
            {recent.map((t) => (
              <li key={t.id} className="flex items-baseline justify-between gap-3 border-b border-edge/60 pb-2 last:border-0">
                <div className="min-w-0">
                  <div className="truncate font-semibold">{t.title}</div>
                  {t.artist ? <div className="truncate text-sm text-muted">{t.artist}</div> : null}
                  <HistoryArt stationId={st.id} title={t.title} artist={t.artist || ""} />
                  <ListenerTrackTools stationId={st.id} title={t.title} artist={t.artist || ""} />
                </div>
                <div className="shrink-0 text-xs text-muted">
                  {new Date(t.startedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                </div>
              </li>
            ))}
            {recent.length === 0 ? <li className="text-sm text-muted">Nothing played yet.</li> : null}
          </ol>
        </div>
        <div className="card p-6">
          <h2 className="font-bold">Most played (30 days)</h2>
          <ol className="mt-3 space-y-2">
            {top.map((t, i) => (
              <li key={`${t.title}-${i}`} className="flex items-baseline justify-between gap-3 border-b border-edge/60 pb-2 last:border-0">
                <div className="min-w-0">
                  <div className="truncate font-semibold">{t.title}</div>
                  {t.artist ? <div className="truncate text-sm text-muted">{t.artist}</div> : null}
                  <HistoryArt stationId={st.id} title={t.title} artist={t.artist || ""} />
                  <ListenerTrackTools stationId={st.id} title={t.title} artist={t.artist || ""} />
                </div>
                <div className="shrink-0 text-xs text-muted">{t.plays}× played</div>
              </li>
            ))}
            {top.length === 0 ? <li className="text-sm text-muted">No plays tracked yet.</li> : null}
          </ol>
        </div>
      </div>

      <div className="flex flex-wrap gap-3">
        <Link className="btn btn-primary" href={`/s/${st.slug || st.id}`}>← Back to the station</Link>
        <Link className="btn btn-ghost" href={`/s/${st.slug || st.id}/now-playing`}>Live now playing →</Link>
        <Link className="btn btn-ghost" href={`/s/${st.slug || st.id}/charts`}>Charts &amp; hype →</Link>
        {stripeConfigured() ? (
          <Link className="btn btn-ghost" href={`/s/${st.slug || st.id}`}>Support the station →</Link>
        ) : null}
      </div>
    </div>
  );
}
