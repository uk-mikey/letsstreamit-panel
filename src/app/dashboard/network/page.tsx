import Link from "next/link";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { canManageStation, stationAccess } from "@/lib/stations";
import { accessibleStations, applyTemplate, networkOverview, type TemplateKind } from "@/lib/network";
import { formatBytes } from "@/lib/media-guard";
import { HeadingIcon } from "@/components/heading-icon";

export const dynamic = "force-dynamic";

/**
 * Network view (src/lib/network.ts): every station this account can reach, in
 * one table, plus the two templates worth copying between stations — the weekly
 * schedule and the rotation rules.
 *
 * A single-station account still gets the page: it is the same numbers as the
 * overview, and the template card simply says there is nothing to copy to yet.
 */
export default async function NetworkPage() {
  const user = await requireUser();
  const [overview, stations] = await Promise.all([networkOverview(user.id), accessibleStations(user.id)]);
  // A template is only copied from and to stations this account manages; crew
  // access to one station is not permission to reprogram it.
  const managed = stations.filter((s) => s.role === "owner");

  async function copyTemplate(formData: FormData) {
    "use server";
    const current = await requireUser();
    const sourceId = String(formData.get("sourceId") || "");
    const kind: TemplateKind | null =
      formData.get("kind") === "rotation" ? "rotation" : formData.get("kind") === "schedule" ? "schedule" : null;
    const targetIds = formData
      .getAll("target")
      .map(String)
      .filter((id) => id && id !== sourceId);
    if (!sourceId || !kind || targetIds.length === 0) return;
    // The same rule as the API route: manage the source, manage every target.
    const source = await stationAccess(current, sourceId);
    if (!source || !canManageStation(source.role)) return;
    for (const id of targetIds) {
      const target = await stationAccess(current, id);
      if (!target || !canManageStation(target.role)) return;
    }
    await applyTemplate(sourceId, targetIds, kind);
    revalidatePath("/dashboard/network");
  }

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight">
            <span aria-hidden className="text-xl leading-none">🌐</span>
            Network
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-muted">
            Every station you can reach — owned or crewed — and the numbers that only make sense
            across all of them.
          </p>
        </div>
        <Link className="btn btn-ghost !py-1.5 !text-xs" href="/dashboard">
          All stations
        </Link>
      </header>

      {overview.stations.length === 0 ? (
        <div className="card p-6">
          <p className="text-sm text-muted">No stations yet. Create one and it appears here.</p>
        </div>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[
              { label: "On air", value: `${overview.totals.onAir} / ${overview.totals.stations}` },
              { label: "Listeners now", value: overview.totals.listeners.toLocaleString() },
              { label: "Peak today", value: overview.totals.peak24h.toLocaleString() },
              { label: "Library", value: `${overview.totals.mediaCount.toLocaleString()} tracks` },
              { label: "Audio on disk", value: formatBytes(overview.totals.storageBytes) },
              { label: "Tips (30 days)", value: `$${(overview.totals.tipsCents30d / 100).toFixed(2)}` },
              { label: "Members", value: overview.totals.members.toLocaleString() },
              { label: "Stations", value: overview.totals.stations.toLocaleString() },
            ].map((kpi) => (
              <div key={kpi.label} className="card p-5">
                <div className="text-xs font-semibold uppercase tracking-wide text-muted">{kpi.label}</div>
                <div className="mt-2 text-2xl font-bold tabular-nums">{kpi.value}</div>
              </div>
            ))}
          </div>

          <div className="card p-6">
            <h2 className="flex items-center gap-2 font-bold">
              <HeadingIcon icon="📻" />
              Stations
            </h2>
            <div className="mt-4 overflow-x-auto">
              <table className="data w-full">
                <thead>
                  <tr>
                    <th>Station</th>
                    <th>Status</th>
                    <th className="text-right">Now</th>
                    <th className="text-right">Peak today</th>
                    <th className="text-right">Tracks</th>
                    <th className="text-right">Storage</th>
                    <th className="text-right">Tips (30d)</th>
                    <th className="text-right">Members</th>
                  </tr>
                </thead>
                <tbody>
                  {overview.stations.map((st) => (
                    <tr key={st.id}>
                      <td>
                        <Link className="font-semibold hover:underline" href={`/dashboard/stations/${st.id}`}>
                          {st.name}
                        </Link>
                        <span className="ml-2 text-xs text-muted">{st.role}</span>
                        {st.lastError ? (
                          <p className="max-w-md truncate text-xs text-red-400">{st.lastError}</p>
                        ) : null}
                      </td>
                      <td>
                        <span className={`badge ${st.status === "running" ? "badge-ok" : ""}`}>{st.status}</span>
                      </td>
                      <td className="text-right tabular-nums">{st.listeners ?? "—"}</td>
                      <td className="text-right tabular-nums">{st.peak24h}</td>
                      <td className="text-right tabular-nums">{st.mediaCount}</td>
                      <td className="text-right tabular-nums">{formatBytes(st.storageBytes)}</td>
                      <td className="text-right tabular-nums">${(st.tipsCents30d / 100).toFixed(2)}</td>
                      <td className="text-right tabular-nums">{st.members}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="card p-6">
            <h2 className="flex items-center gap-2 font-bold">
              <HeadingIcon icon="📋" />
              Copy a template
            </h2>
            <p className="mt-1 max-w-2xl text-sm text-muted">
              Take one station&rsquo;s weekly schedule or rotation rules and apply them to the others.
              The target&rsquo;s own rows of that kind are replaced; a rotation rule that points at a
              playlist is skipped unless the target has a playlist with the same name.
            </p>
            {managed.length < 2 ? (
              <p className="mt-3 text-sm text-muted">
                This needs at least two stations you own — there is nothing to copy to yet.
              </p>
            ) : (
              <form action={copyTemplate} className="mt-4 grid gap-4 sm:grid-cols-2">
                <label>
                  <span className="mb-1 block text-sm font-semibold">Template from</span>
                  <select name="sourceId" className="input" defaultValue={managed[0]?.id ?? ""}>
                    {managed.map((st) => (
                      <option key={st.id} value={st.id}>
                        {st.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  <span className="mb-1 block text-sm font-semibold">What to copy</span>
                  <select name="kind" className="input" defaultValue="schedule">
                    <option value="schedule">Weekly schedule</option>
                    <option value="rotation">Rotation rules</option>
                  </select>
                </label>
                <fieldset className="sm:col-span-2">
                  <legend className="mb-2 text-sm font-semibold">Apply to</legend>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {managed.map((st) => (
                      <label key={st.id} className="flex items-center gap-2 rounded-lg border border-edge px-3 py-2 text-sm">
                        <input type="checkbox" name="target" value={st.id} />
                        <span className="truncate">{st.name}</span>
                      </label>
                    ))}
                  </div>
                </fieldset>
                <div className="sm:col-span-2">
                  <button className="btn btn-primary !py-1.5 !text-sm" type="submit">
                    Copy template
                  </button>
                </div>
              </form>
            )}
          </div>
        </>
      )}
    </div>
  );
}
