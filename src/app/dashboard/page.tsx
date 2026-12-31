import Link from "next/link";
import { asc, eq, inArray, or } from "drizzle-orm";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { crewStationIds } from "@/lib/crew";
import { StationThemeBadge, StatusBadge } from "@/components/ui";
import { StationActions, CreateStationForm } from "@/components/station-controls";
import { ImportStationForm } from "@/components/station-transfer";
import { MigrationImportForm } from "@/components/migration-import";
import { HeadingIcon } from "@/components/heading-icon";
import { tuneInRelative } from "@/lib/tune-in";
import { engineStatuses, isIcecast } from "@/lib/streams";
import { videoEngineStatuses } from "@/lib/video";
import { engineLabel } from "@/lib/engines";
import { STATION_PRESETS } from "@/lib/station-presets";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const user = await requireUser();
  // Engine/plan limits are the panel administrator's to set, not an owner's.
  const canEditLimits = user.role === "admin";
  // What the New station form can honestly offer: the binary is probed here,
  // on the server, rather than assumed from the engine id.
  const engineStatus = engineStatuses();
  const videoStatuses = videoEngineStatuses();
  // Own stations plus the ones this account joins as a DJ (src/lib/crew.ts).
  const crewIds = await crewStationIds(user.id);
  const rows = await db()
    .select()
    .from(stations)
    .where(
      crewIds.length > 0
        ? or(eq(stations.userId, user.id), inArray(stations.id, crewIds))
        : eq(stations.userId, user.id)
    )
    .orderBy(asc(stations.createdAt));

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2.5 text-3xl font-bold tracking-tight">
            <span aria-hidden className="text-2xl leading-none">📻</span>
            Your stations
          </h1>
          <p className="mt-1 text-sm text-muted">
            Welcome back, {user.name || user.email}. Spin up a stream or manage the ones you have.
          </p>
        </div>
        {!user.emailVerified ? (
          <Link href="/dashboard/settings" className="badge badge-ember">
            Verify your email →
          </Link>
        ) : null}
      </div>

      {rows.length === 0 ? (
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="card p-10 text-center">
            <div className="mx-auto h-14 w-14 rounded-2xl bg-gradient-to-br from-ember to-flame" />
            <h2 className="mt-4 flex items-center justify-center gap-2 text-xl font-bold">
              <HeadingIcon icon="🚀" className="text-xl" />
              Create your first station
            </h2>
            <p className="mx-auto mt-2 max-w-md text-sm text-muted">
              Pick a radio engine (Icecast 2, Icecast KH, RSAS or a Shoutcast DNAS) or a live-video
              station, and we&apos;ll allocate a port, mount point and source password automatically.
            </p>
            <div className="mx-auto mt-6 max-w-md">
              <CreateStationForm
                canEditLimits={canEditLimits}
                engineStatus={engineStatus}
                videoEngineStatuses={videoStatuses}
                assignedEngine={canEditLimits ? undefined : user.streamingEngine}
                presets={STATION_PRESETS}
              />
            </div>
          </div>
          <ImportStationForm />
          <div className="lg:col-span-2">
            <MigrationImportForm />
          </div>
          <Link href="/dashboard/ai" className="card p-6 font-bold text-ember lg:col-span-2">
            ✨ AI desk — ask about your stations with your own key →
          </Link>
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="card p-6">
            <h2 className="flex items-center gap-2 font-bold">
              <HeadingIcon icon="➕" />
              New station
            </h2>
            <p className="mb-4 mt-1 text-sm text-muted">Ports are auto-allocated from the admin range.</p>
            <CreateStationForm
              canEditLimits={canEditLimits}
              engineStatus={engineStatus}
              videoEngineStatuses={videoStatuses}
              assignedEngine={canEditLimits ? undefined : user.streamingEngine}
              presets={STATION_PRESETS}
            />
          </div>

          {/* Cross-publishing the other way: a package from another panel. */}
          <ImportStationForm />

          {/* Moving in from a different product altogether. */}
          <div className="lg:col-span-2">
            <MigrationImportForm />
          </div>

          <Link href="/dashboard/favorites" className="card p-6 font-bold text-ember">♡ Your favorite tracks →</Link>
          <Link href="/dashboard/ai" className="card p-6 font-bold text-ember">✨ AI desk — ask about your stations →</Link>
          {rows.map((st) => {
            const tune = tuneInRelative(st);
            const video = st.kind === "video";
            return (
            <div key={st.id} className="card p-6">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <Link
                    href={`/dashboard/stations/${st.id}`}
                    className="break-words text-lg font-bold hover:text-ember"
                  >
                    {st.name}
                  </Link>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted">
                    {st.userId !== user.id ? (
                      <span className="badge badge-ok" title="You are on this station's DJ crew">
                        DJ
                      </span>
                    ) : null}
                    <span className="badge badge-ember !normal-case">{engineLabel(st.engine)}</span>
                    {st.kind === "video" ? <span className="badge badge-ember">video</span> : null}
                    <StationThemeBadge theme={st.theme} accent={st.accent} />
                    <span>: {st.port}</span>
                    <span>·</span>
                    <span>{isIcecast(st.engine) ? st.mount : "/"}</span>
                    <span>·</span>
                    <span>max {st.maxListeners}</span>
                  </div>
                </div>
                <StatusBadge status={st.status} autodj={st.autodjEnabled} />
              </div>
              {st.lastError ? (
                <pre className="mt-3 max-h-24 overflow-auto rounded bg-raised p-2 text-[11px] text-[#ff8a80]">
                  {st.lastError}
                </pre>
              ) : null}
              <div className="mt-4 flex flex-wrap gap-2">
                <StationActions stationId={st.id} status={st.status} autodj={st.autodjEnabled} />
                {/* Tune-in links: play what you're broadcasting right now, or
                    open the public page/listeners see. */}
                {st.status === "running" && !video ? (
                  <a
                    href={tune.streamUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="btn btn-primary !py-1.5 !text-sm"
                  >
                    ▶ Tune in
                  </a>
                ) : null}
                <Link href={tune.page} className="btn btn-ghost !py-1.5 !text-sm">
                  {video ? "Watch page" : "Public page"}
                </Link>
                <Link href={`/dashboard/stations/${st.id}`} className="btn btn-ghost !py-1.5 !text-sm">
                  Manage →
                </Link>
              </div>
            </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
