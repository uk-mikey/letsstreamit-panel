import { and, desc, eq, gte } from "drizzle-orm";
import { requireStation } from "@/lib/stations";
import { db } from "@/lib/db";
import { healthEvents, listenerStats } from "@/lib/schema";
import { listenerBreakdown } from "@/lib/history";
import { earlyExitSentence, tuneOutReport } from "@/lib/tune-out";
import { formatBytes, formatListenerHours, usageRows, usageTotals } from "@/lib/usage";
import {
  HEAT_WEEK_CHOICES,
  buildHeatmap,
  normalizeHeatWeeks,
} from "@/lib/best-time";
import { BestTimeHeatmap } from "@/components/best-time-heatmap";
import { HeadingIcon } from "@/components/heading-icon";

export const dynamic = "force-dynamic";

const KIND_BADGE: Record<string, string> = {
  down: "badge badge-error",
  recovered: "badge badge-ok",
  restarted: "badge badge-ember",
  alerted: "badge badge-ember",
};

/**
 * Analytics tab (F17/F18): listener geography & referrers plus the station's
 * health event log (downtime, recoveries, restarts) with webhook alerts.
 */
export default async function AnalyticsPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ weeks?: string }>;
}) {
  const { id } = await params;
  const { weeks: weeksParam } = await searchParams;
  // Best-time heatmap range (?weeks=2|4|8|12#best-time); anything else is 4 weeks.
  const heatWeeks = normalizeHeatWeeks(weeksParam);
  const heatSince = new Date(Date.now() - heatWeeks * 7 * 86_400_000);
  const { st } = await requireStation(id);
  const [breakdown, health, tuneOut, usage, heatSamples] = await Promise.all([
    listenerBreakdown(st.id, 30),
    db()
      .select()
      .from(healthEvents)
      .where(eq(healthEvents.stationId, st.id))
      .orderBy(desc(healthEvents.ts))
      .limit(50),
    tuneOutReport(st.id, 30),
    usageRows(st.id, 30),
    // The one-minute listener samples the scheduler records while the station runs.
    db()
      .select({ ts: listenerStats.ts, listeners: listenerStats.listeners })
      .from(listenerStats)
      .where(and(eq(listenerStats.stationId, st.id), gte(listenerStats.ts, heatSince)))
      .orderBy(listenerStats.ts),
  ]);
  const heatmap = buildHeatmap(heatSamples, { timeZone: st.timezone, weeks: heatWeeks });
  const transfer = usageTotals(usage);
  const max = (rows: { hits: number }[]) => Math.max(1, ...rows.map((r) => r.hits));

  return (
    <div className="space-y-6">
      <div className="card p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-bold">
              <HeadingIcon icon="📊" />
              Capacity &amp; transfer
            </h2>
            <p className="mt-1 text-sm text-muted">
              Last 30 days, integrated from the listener sample the scheduler takes every minute.
            </p>
          </div>
          <a className="btn btn-ghost" href={`/api/stations/${st.id}/usage?format=csv`}>
            Export CSV
          </a>
        </div>
        <div className="mt-4 grid grid-cols-3 gap-2 text-center">
          <div className="rounded-lg bg-raised p-3">
            <div className="text-lg font-bold">{formatListenerHours(transfer.listenerSeconds)}</div>
            <div className="text-[11px] uppercase tracking-wide text-muted">listener-hours</div>
          </div>
          <div className="rounded-lg bg-raised p-3">
            <div className="text-lg font-bold">{formatBytes(transfer.bytes)}</div>
            <div className="text-[11px] uppercase tracking-wide text-muted">est. transfer</div>
          </div>
          <div className="rounded-lg bg-raised p-3">
            <div className="text-lg font-bold">{transfer.peak}</div>
            <div className="text-[11px] uppercase tracking-wide text-muted">peak listeners</div>
          </div>
        </div>
        <p className="mt-3 text-xs leading-relaxed text-muted">
          Transfer is an estimate: listener-seconds × this station&apos;s bitrate, in decimal GB.
          A video station counts its listening time but claims no transfer, because its ingest
          does not report a bitrate for one.
        </p>
      </div>

      {/* Best time to go live (src/lib/best-time.ts): the same listener samples
          the capacity card sums, laid out by weekday and hour in station time. */}
      <BestTimeHeatmap
        heatmap={heatmap}
        hrefBase={`/dashboard/stations/${st.id}/analytics`}
        weekChoices={HEAT_WEEK_CHOICES}
      />

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="card p-6">
          <h2 className="flex items-center gap-2 font-bold">
            <HeadingIcon icon="🌍" />
            Listeners by country
          </h2>
          <p className="mt-1 text-sm text-muted">Last 30 days, from edge request headers.</p>
          <ul className="mt-4 space-y-2">
            {breakdown.countries.map((c) => (
              <li key={c.label}>
                <div className="flex items-center justify-between text-sm">
                  <span>{c.label}</span>
                  <span className="text-muted">{c.hits}</span>
                </div>
                <div className="mt-1 h-2 rounded-full bg-edge">
                  <div
                    className="h-2 rounded-full bg-ember"
                    style={{ width: `${Math.round((c.hits / max(breakdown.countries)) * 100)}%` }}
                  />
                </div>
              </li>
            ))}
            {breakdown.countries.length === 0 ? (
              <li className="text-sm text-muted">No listener data yet.</li>
            ) : null}
          </ul>
        </div>
        <div className="card p-6">
          <h2 className="flex items-center gap-2 font-bold">
            <HeadingIcon icon="🔗" />
            Top referrers
          </h2>
          <p className="mt-1 text-sm text-muted">Where listeners tuned in from (host names only).</p>
          <ul className="mt-4 space-y-2">
            {breakdown.referrers.map((r) => (
              <li key={r.label}>
                <div className="flex items-center justify-between text-sm">
                  <span className="truncate">{r.label}</span>
                  <span className="text-muted">{r.hits}</span>
                </div>
                <div className="mt-1 h-2 rounded-full bg-edge">
                  <div
                    className="h-2 rounded-full bg-flame"
                    style={{ width: `${Math.round((r.hits / max(breakdown.referrers)) * 100)}%` }}
                  />
                </div>
              </li>
            ))}
            {breakdown.referrers.length === 0 ? (
              <li className="text-sm text-muted">No referrer data yet.</li>
            ) : null}
          </ul>
        </div>
      </div>

      {/* Tune-out (src/lib/tune-out.ts): the player reports each ended session,
          so this is where listeners leave — a programming decision rather than
          a vanity metric. */}
      <div className="card p-6" id="tune-out">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 font-bold">
              <HeadingIcon icon="🚪" />
              Where listeners leave
            </h2>
            <p className="mt-1 max-w-2xl text-sm text-muted">
              Reported by the player when a session ends, last 30 days. Nothing here identifies a
              listener — only how long they played and what was on air at the end.
            </p>
          </div>
          <span className="text-xs uppercase tracking-widest text-muted">
            {tuneOut.sessions.toLocaleString()} sessions · avg {Math.round(tuneOut.averageSeconds / 60)}m
          </span>
        </div>
        <p className="mt-3 text-sm font-semibold">{earlyExitSentence(tuneOut)}</p>
        <ul className="mt-4 space-y-2">
          {tuneOut.buckets.map((bucket) => (
            <li key={bucket.label}>
              <div className="flex items-center justify-between text-sm">
                <span>{bucket.label}</span>
                <span className="text-muted tabular-nums">
                  {bucket.sessions} · {bucket.share}%
                </span>
              </div>
              <div className="mt-1 h-2 rounded-full bg-edge">
                <div className="h-2 rounded-full bg-ember" style={{ width: `${bucket.share}%` }} />
              </div>
            </li>
          ))}
        </ul>
        {tuneOut.leakers.length > 0 ? (
          <div className="mt-6 overflow-x-auto">
            <table className="data w-full">
              <thead>
                <tr>
                  <th>Track that loses people soonest</th>
                  <th className="text-right">Sessions</th>
                  <th className="text-right">Left in the intro</th>
                </tr>
              </thead>
              <tbody>
                {tuneOut.leakers.map((row) => (
                  <tr key={`${row.artist}-${row.track}`}>
                    <td>
                      <div className="font-semibold">{row.track}</div>
                      {row.artist ? <div className="text-sm text-muted">{row.artist}</div> : null}
                    </td>
                    <td className="text-right tabular-nums">{row.sessions}</td>
                    <td className="text-right tabular-nums">{row.earlyShare}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="mt-6 text-sm text-muted">
            Per-track detail needs at least three ended sessions on a track.
          </p>
        )}
      </div>

      <div className="card p-6">
        <h2 className="flex items-center gap-2 font-bold">
          <HeadingIcon icon="🩺" />
          Health &amp; alerts
        </h2>
        <p className="mt-1 text-sm text-muted">
          The monitor checks the engine every minute. Downtime and recoveries are logged here and
          pushed to your webhooks (offline / go_live events).
        </p>
        <div className="mt-4 overflow-x-auto">
          <table className="data w-full">
            <thead>
              <tr><th>When</th><th>Event</th><th>Detail</th></tr>
            </thead>
            <tbody>
              {health.map((h) => (
                <tr key={h.id}>
                  <td className="whitespace-nowrap text-sm text-muted">
                    {new Date(h.ts).toLocaleString()}
                  </td>
                  <td><span className={KIND_BADGE[h.kind] || "badge"}>{h.kind}</span></td>
                  <td className="max-w-xl truncate">{h.detail || "—"}</td>
                </tr>
              ))}
              {health.length === 0 ? (
                <tr><td colSpan={3} className="text-muted">No health events — all quiet.</td></tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
