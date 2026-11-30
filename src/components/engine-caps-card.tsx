import { cpuPercentOf, memoryMbOf, inspectStationCaps, type CapsVerdict } from "@/lib/engine-caps-report";
import { HeadingIcon } from "@/components/heading-icon";

/**
 * The Health tab's answer to "are the caps real?".
 *
 * Rendered on the server from the kernel's own view — `/proc/<pid>/cgroup` and
 * the cgroup's limit files — rather than from anything the panel remembers
 * writing. A station whose engines are capped says so with the numbers; one whose
 * host cannot cap says why, instead of showing an empty green card.
 */
const BADGE: Record<CapsVerdict, { label: string; className: string }> = {
  enforced: { label: "enforced", className: "badge badge-ok" },
  partial: { label: "partly enforced", className: "badge badge-ember" },
  uncapped: { label: "not enforced", className: "badge badge-error" },
  idle: { label: "no engine running", className: "badge" },
  unsupported: { label: "host cannot cap", className: "badge badge-error" },
};

export function EngineCapsCard({ station }: { station: { id: string; streamKey?: string | null } }) {
  const report = inspectStationCaps(station);
  const badge = BADGE[report.verdict];

  return (
    <div className="card p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-bold">
            <HeadingIcon icon="🧮" />
            Engine resource caps
          </h2>
          <p className="mt-1 max-w-2xl text-sm text-muted">
            Each station&apos;s engines run in their own cgroup with memory, CPU and process limits, so
            one run-away encoder cannot take the whole host. This is read from the kernel, not from
            the panel&apos;s intentions.
          </p>
        </div>
        <span className={badge.className}>{badge.label}</span>
      </div>

      <p className="mt-3 text-sm text-muted">{report.detail}</p>
      {report.base ? (
        <p className="mt-1 font-mono text-[11px] text-muted">{report.base}/engine-*</p>
      ) : null}

      {report.rows.some((row) => row.present) ? (
        <div className="mt-4 overflow-x-auto">
          <table className="data w-full">
            <thead>
              <tr>
                <th>Engine</th>
                <th>PIDs</th>
                <th>Memory</th>
                <th>CPU</th>
                <th>Processes</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {report.rows
                .filter((row) => row.present)
                .map((row) => (
                  <tr key={`${row.kind}-${row.dir}`}>
                    <td className="font-mono text-xs">{row.kind}</td>
                    <td>{row.pids.length > 0 ? row.pids.join(", ") : "—"}</td>
                    <td>
                      {memoryMbOf(row.limits.memory) !== null
                        ? `${memoryMbOf(row.limits.memory)} MB`
                        : (row.limits.memory ?? "—")}
                    </td>
                    <td>{cpuPercentOf(row.limits.cpu) !== null ? `${cpuPercentOf(row.limits.cpu)}%` : (row.limits.cpu ?? "—")}</td>
                    <td>{row.limits.pids ?? "—"}</td>
                    <td>
                      <span className={row.enforced && row.misplaced.length === 0 ? "badge badge-ok" : "badge badge-ember"}>
                        {row.note}
                      </span>
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {report.verdict === "unsupported" ? (
        <p className="mt-3 text-xs text-muted">
          Engines are running uncapped, not failing. The installer writes <code>Delegate=yes</code>{" "}
          into the panel&apos;s systemd unit; on systemd 254 and newer it also writes{" "}
          <code>DelegateSubgroup=panel</code>. After changing the unit,{" "}
          <code>systemctl daemon-reload &amp;&amp; systemctl restart letsstreamit</code>, then reload
          this tab.
        </p>
      ) : null}
      {report.verdict === "partial" || report.verdict === "uncapped" ? (
        <p className="mt-3 text-xs text-muted">
          A cap that is not enforced is worse than none, because it looks protected. Check the
          engine&apos;s own log for the line the panel writes when it starts uncapped, and the
          delegation reason above. <code>npm run check:caps</code> prints the same report for every
          station on the host.
        </p>
      ) : null}
    </div>
  );
}
