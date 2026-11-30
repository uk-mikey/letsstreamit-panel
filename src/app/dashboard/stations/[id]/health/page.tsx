import Link from "next/link";
import { requireStation } from "@/lib/stations";
import { StationHealth } from "@/components/station-health";
import { EngineCapsCard } from "@/components/engine-caps-card";
import { auditLabel, listStationAudit } from "@/lib/audit";
import { stationUptime } from "@/lib/station-status";
import { HeadingIcon } from "@/components/heading-icon";

export const dynamic = "force-dynamic";

/**
 * Health tab: the live engine checks (StationHealth) plus the two things that
 * belong beside them — the public status page and badge others can embed
 * (src/lib/station-status.ts), and the station's own audit trail
 * (src/lib/audit.ts), so "it changed on Tuesday" has an answer.
 */
export default async function HealthPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { st } = await requireStation(id);
  const [audit, uptime] = await Promise.all([listStationAudit(st.id, 25), stationUptime(st.id, 30)]);
  const badge = `/api/stations/${st.id}/badge`;

  return (
    <div className="space-y-6">
      <StationHealth stationId={st.id} />

      {/* The caps, as the kernel sees them — the same report `npm run check:caps`
          prints, so "is this station actually capped?" has one answer. */}
      <EngineCapsCard station={{ id: st.id, streamKey: st.streamKey ?? null }} />

      <div className="card p-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-bold">
              <HeadingIcon icon="🌐" />
              Public status
            </h2>
            <p className="mt-1 max-w-2xl text-sm text-muted">
              A public page with the last 30 days of uptime, and an SVG badge you can put on your
              own site with one image tag. Uptime is sampled once a minute while the engine runs.
            </p>
          </div>
          {st.slug ? (
            <Link className="btn btn-ghost !py-1.5 !text-xs" href={`/s/${st.slug}/status`}>
              Open status page
            </Link>
          ) : (
            <span className="text-xs text-muted">Publish a public address to share the page.</span>
          )}
        </div>
        <p className="mt-3 text-sm text-muted">
          30-day uptime <strong className="text-foreground">{uptime.share.toFixed(1)}%</strong> ·{" "}
          {uptime.samples.toLocaleString()} samples · peak {uptime.peak.toLocaleString()}
        </p>
        <code className="mt-3 block overflow-x-auto rounded-md border border-edge bg-raised px-2 py-1.5 font-mono text-xs">
          {`<img src="${badge}" alt="${st.name} status" width="220" height="36">`}
        </code>
      </div>

      <div className="card p-6">
        <h2 className="flex items-center gap-2 font-bold">
          <HeadingIcon icon="📋" />
          Who changed what
        </h2>
        <p className="mt-1 text-sm text-muted">
          Settings, media changes, episodes and schedule edits, with the account that made them.
        </p>
        <div className="mt-4 overflow-x-auto">
          <table className="data w-full">
            <thead>
              <tr>
                <th>When</th>
                <th>Who</th>
                <th>Action</th>
                <th>Detail</th>
              </tr>
            </thead>
            <tbody>
              {audit.map((row) => (
                <tr key={row.id}>
                  <td className="whitespace-nowrap text-sm text-muted">{new Date(row.createdAt).toLocaleString()}</td>
                  <td>{row.actorName}</td>
                  <td className="whitespace-nowrap text-sm">{auditLabel(row.action)}</td>
                  <td className="max-w-xl truncate text-sm text-muted">{row.detail}</td>
                </tr>
              ))}
              {audit.length === 0 ? (
                <tr>
                  <td colSpan={4} className="text-muted">
                    No changes recorded yet.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
