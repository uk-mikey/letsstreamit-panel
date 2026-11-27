import type { Metadata } from "next";
import Link from "next/link";
import { resolveSponsorLink, sponsorPortalReport, portalRange } from "@/lib/sponsor-portal";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Sponsor report",
  // A link is the authorization, so it must never end up in an index — and the
  // token must not travel in a Referer to anywhere a click leads.
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

const DAY_OPTIONS = [7, 30, 90] as const;

function period(days: number): string {
  return days === 7 ? "last 7 days" : `last ${days} days`;
}

/**
 * The sponsor's own report page (src/lib/sponsor-portal.ts).
 *
 * Deliberately outside the dashboard: no sign-in, no navigation, nothing but the
 * numbers for the period and a CSV. The reach figure is an estimate and is
 * labelled as one — the panel knows the audience, not who heard that spot.
 */
export default async function SponsorReportPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ days?: string }>;
}) {
  const { token } = await params;
  const { days: daysParam } = await searchParams;
  const resolved = await resolveSponsorLink(token);
  if (!resolved) {
    return (
      <main className="mx-auto flex min-h-screen max-w-2xl flex-col items-center justify-center px-5 py-16 text-center">
        <h1 className="text-2xl font-bold">This report link is not valid</h1>
        <p className="mt-3 max-w-md text-sm text-muted">
          It may have expired, been revoked by the station, or been copied incompletely. Ask the
          station for a fresh link.
        </p>
      </main>
    );
  }
  const { link, station } = resolved;
  const days = DAY_OPTIONS.includes(Number(daysParam) as (typeof DAY_OPTIONS)[number]) ? Number(daysParam) : 30;
  const report = await sponsorPortalReport(station.id, link, portalRange(days));
  const maxDay = Math.max(1, ...report.daily.map((d) => d.plays));

  return (
    <main className="mx-auto max-w-4xl px-5 py-12">
      <header className="border-b border-edge pb-6">
        <p className="text-xs font-semibold uppercase tracking-widest text-muted">Sponsor report</p>
        <h1 className="mt-2 text-3xl font-bold">{link.sponsor}</h1>
        <p className="mt-1 text-sm text-muted">
          {station.name} · {period(days)} · {report.from.toISOString().slice(0, 10)} to{" "}
          {report.to.toISOString().slice(0, 10)}
        </p>
        {link.contactNote ? <p className="mt-3 max-w-2xl text-sm">{link.contactNote}</p> : null}
        <nav className="mt-4 flex flex-wrap gap-2" aria-label="Report period">
          {DAY_OPTIONS.map((option) => (
            <Link
              key={option}
              href={`/sponsor/${token}?days=${option}`}
              aria-current={option === days ? "page" : undefined}
              className={`rounded-lg border px-3 py-1.5 text-xs font-semibold ${
                option === days ? "border-ember bg-ember/10 text-ember" : "border-edge text-muted hover:text-foreground"
              }`}
            >
              {option} days
            </Link>
          ))}
        </nav>
      </header>

      <section className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[
          { label: "Plays", value: report.totalPlays.toLocaleString() },
          { label: "Spots reported", value: report.spotCount.toLocaleString() },
          { label: "Average audience", value: report.averageListeners.toLocaleString() },
          { label: "Estimated reach", value: report.reachEstimate.toLocaleString() },
        ].map((kpi) => (
          <div key={kpi.label} className="card p-5">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-muted">{kpi.label}</p>
            <p className="mt-2 text-2xl font-bold tabular-nums">{kpi.value}</p>
          </div>
        ))}
      </section>

      <section className="card mt-6 p-6">
        <h2 className="font-bold">By spot</h2>
        {report.rows.length === 0 ? (
          <p className="mt-2 text-sm text-muted">
            No spots are configured for this report yet. Once they air, plays appear here.
          </p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="data w-full">
              <thead>
                <tr>
                  <th>Spot</th>
                  <th>Type</th>
                  <th className="text-right">Plays</th>
                  <th>Last aired</th>
                </tr>
              </thead>
              <tbody>
                {report.rows.map((row) => (
                  <tr key={`${row.spot}-${row.kind}`}>
                    <td>{row.spot}</td>
                    <td className="text-muted">{row.kind}</td>
                    <td className="text-right tabular-nums">{row.plays}</td>
                    <td className="whitespace-nowrap text-sm text-muted">
                      {row.lastPlayed ? new Date(row.lastPlayed).toLocaleString() : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {report.daily.length > 0 ? (
        <section className="card mt-6 p-6">
          <h2 className="font-bold">Day by day</h2>
          <ul className="mt-4 space-y-2">
            {report.daily.map((day) => (
              <li key={day.day} className="flex items-center gap-3 text-sm">
                <span className="w-24 shrink-0 text-muted">{day.day}</span>
                <span className="h-2 flex-1 rounded-full bg-edge">
                  <span
                    className="block h-2 rounded-full bg-ember"
                    style={{ width: `${Math.round((day.plays / maxDay) * 100)}%` }}
                  />
                </span>
                <span className="w-10 shrink-0 text-right tabular-nums">{day.plays}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <footer className="mt-8 flex flex-wrap items-center justify-between gap-3 border-t border-edge pt-5 text-xs text-muted">
        <p className="max-w-lg">
          Reach is an estimate: plays multiplied by the average audience while they aired. It is
          not a count of individual listeners.
          {link.expiresAt ? ` This link expires ${link.expiresAt.toISOString().slice(0, 10)}.` : ""}
        </p>
        <a
          className="rounded-lg border border-edge px-3 py-2 font-semibold text-foreground hover:border-ember"
          href={`/api/sponsor/${token}?days=${days}`}
        >
          Download CSV
        </a>
      </footer>
    </main>
  );
}
