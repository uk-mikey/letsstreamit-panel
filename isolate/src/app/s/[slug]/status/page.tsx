import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { stationUptime } from "@/lib/station-status";
import { stationTheme, stationThemeStyle } from "@/lib/themes";

export const dynamic = "force-dynamic";

async function findStation(slug: string) {
  const rows = await db().select().from(stations).where(eq(stations.slug, slug)).limit(1);
  return rows[0] ?? null;
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const st = await findStation(slug);
  return st
    ? { title: `Status — ${st.name}`, description: `${st.name}: on-air status and 30-day uptime.` }
    : { title: "Not found" };
}

/**
 * Public station status (src/lib/station-status.ts).
 *
 * Uptime is a share of one-minute engine samples, which is what the panel can
 * actually observe — so the page says "sampled every minute" rather than
 * presenting a promise. The badge at the top is the same SVG a station can embed
 * on its own site with one <img>.
 */
export default async function StationStatusPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const st = await findStation(slug);
  if (!st) notFound();

  const uptime = await stationUptime(st.id, 30);
  const live = st.status === "running";
  const theme = stationTheme(st.theme, st.accent, "panel");
  const badgeUrl = `/api/stations/${st.id}/badge`;

  return (
    <div className="mx-auto max-w-3xl space-y-6" style={stationThemeStyle(theme)}>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <span className={`badge ${live ? "badge-ok" : ""}`}>{live ? "On air" : "Off air"}</span>
          <h1 className="mt-2 text-3xl font-bold tracking-tight">{st.name} — status</h1>
          <p className="mt-1 text-muted">Last 30 days, sampled once a minute while the engine was running.</p>
        </div>
        <div className="flex gap-2">
          <Link className="btn btn-ghost !py-1.5 !text-sm" href={`/s/${st.slug || st.id}`}>
            Listen
          </Link>
          <Link className="btn btn-ghost !py-1.5 !text-sm" href={`/s/${st.slug || st.id}/episodes`}>
            Episodes
          </Link>
        </div>
      </header>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[
          { label: "On air now", value: live ? "Yes" : "No" },
          { label: "Listeners", value: uptime.listeners === null ? "—" : uptime.listeners.toLocaleString() },
          { label: "30-day uptime", value: `${uptime.share.toFixed(1)}%` },
          { label: "Peak audience", value: uptime.peak.toLocaleString() },
        ].map((kpi) => (
          <div key={kpi.label} className="card p-5">
            <div className="text-xs font-semibold uppercase tracking-wide text-muted">{kpi.label}</div>
            <div className="mt-2 text-2xl font-bold tabular-nums">{kpi.value}</div>
          </div>
        ))}
      </div>

      <div className="card p-6">
        <h2 className="font-bold">Uptime</h2>
        <div className="mt-3 h-3 rounded-full bg-edge">
          <div className="h-3 rounded-full bg-ember" style={{ width: `${Math.max(1, uptime.share)}%` }} />
        </div>
        <p className="mt-3 text-sm text-muted">
          {uptime.samples.toLocaleString()} one-minute samples recorded in the window. A minute with
          no sample is a minute the engine did not answer.
        </p>
        {uptime.lastIncident ? (
          <p className="mt-2 text-sm">
            Last downtime: {new Date(uptime.lastIncident.ts).toLocaleString()} —{" "}
            {uptime.lastIncident.detail || "engine stopped answering"}.
          </p>
        ) : (
          <p className="mt-2 text-sm text-muted">No downtime recorded in the last 30 days.</p>
        )}
      </div>

      <div className="card p-6">
        <h2 className="font-bold">Put this on your site</h2>
        <p className="mt-1 text-sm text-muted">
          One image, no script — it follows the station&rsquo;s live status.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={badgeUrl} alt={`${st.name} status`} width={220} height={36} />
          <code className="min-w-0 flex-1 truncate rounded-md border border-edge bg-raised px-2 py-1.5 font-mono text-xs">
            {`<img src="${badgeUrl}" alt="${st.name} status" width="220" height="36">`}
          </code>
        </div>
      </div>
    </div>
  );
}
