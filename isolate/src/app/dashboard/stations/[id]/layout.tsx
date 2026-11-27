import Link from "next/link";
import { canManageStation, requireStation, roleLabel } from "@/lib/stations";
import { isIcecast } from "@/lib/streams";
import { engineLabel } from "@/lib/engines";
import { StatusBadge } from "@/components/ui";
import { StationTabs } from "@/components/station-tabs";

export const dynamic = "force-dynamic";

export default async function StationLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const { st, role } = await requireStation(id);
  const canManage = canManageStation(role);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="min-w-0 break-words text-3xl font-bold tracking-tight">{st.name}</h1>
            <StatusBadge status={st.status} autodj={st.autodjEnabled} />
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted">
            <span className="badge badge-ember !normal-case">{engineLabel(st.engine)}</span>
            {role !== "owner" ? (
              <span className="badge badge-ok" title="Your role on this station">
                {roleLabel(role)}
              </span>
            ) : null}
            {st.kind === "video" ? <span className="badge badge-ember">live video</span> : null}
            <span>port {st.port}</span>
            <span>·</span>
            <span>{st.kind === "video" ? "RTMP ingest" : isIcecast(st.engine) ? st.mount : "mount /"}</span>
          </div>
        </div>
        <Link href="/dashboard" className="btn btn-ghost !py-1.5 !text-sm">
          ← All stations
        </Link>
      </div>

      <StationTabs id={st.id} kind={st.kind} canManage={canManage} />

      {children}
    </div>
  );
}
