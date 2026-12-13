import Link from "next/link";
import { requireAdmin } from "@/lib/auth";
import { AdminHealth } from "@/components/admin-health";
import { AdminHype } from "@/components/admin-hype";
import { PanelLicenseDetails } from "@/components/panel-license";
import { panelLicenseState, panelLicenseStatusUrl } from "@/lib/panel-license";
import { SectionBookmark } from "@/components/overview-bookmarks";
import { busiestStations, networkHype, networkHypeTotals } from "@/lib/reactions";
import { HYPE_WINDOWS } from "@/lib/hype";
import { hypeBlockedStats } from "@/lib/hype-limit";

export const dynamic = "force-dynamic";

export default async function AdminOverviewPage() {
  await requireAdmin();

  // The hype board's default window, rendered on the server so the overview
  // shows real numbers without waiting for a client fetch.
  const [hypeTotals, hypeTop, hypeStations, hypeBlocked, licence] = await Promise.all([
    networkHypeTotals(7),
    networkHype(7, 10),
    busiestStations(7, 8),
    hypeBlockedStats(7),
    panelLicenseState(),
  ]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2.5 text-3xl font-bold tracking-tight">
            <span aria-hidden className="text-2xl leading-none">🖥️</span>
            System overview
          </h1>
          <p className="mt-1 text-sm text-muted">
            Licence, engine processes, ports, listeners and server health — live.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link href="/admin/stations/new" className="btn btn-primary !px-5 !py-2.5 !text-base">
            + New station
          </Link>
          <Link href="/admin/users" className="btn btn-ghost !py-1.5 !text-sm">
            Manage users
          </Link>
          <Link href="/admin/stations" className="btn btn-ghost !py-1.5 !text-sm">
            All stations
          </Link>
          <Link href="/admin/plugins" className="btn btn-ghost !py-1.5 !text-sm">
            Plugins
          </Link>
          <Link href="/admin/ai" className="btn btn-ghost !py-1.5 !text-sm">
            AI console
          </Link>
        </div>
      </div>

      <SectionBookmark
        icon={<span>🔑</span>}
        label="Licence"
        href="#licence"
      />
      <SectionBookmark
        icon={<span>🖥️</span>}
        label="Server health"
        href="#server"
      />
      <SectionBookmark
        icon={<span>⚙️</span>}
        label="Engine status"
        href="#engines"
      />
      <SectionBookmark
        icon={<span>📻</span>}
        label="Station processes"
        href="#stations"
      />
      <SectionBookmark
        icon={<span>🔥</span>}
        label="Listener hype"
        href="#hype"
      />

      {licence.info ? (
        <PanelLicenseDetails
          info={licence.info}
          statusUrl={panelLicenseStatusUrl(licence.info.server)}
          pro={licence.pro}
          plan={licence.plan}
        />
      ) : null}

      <AdminHealth />

      <AdminHype
        initial={{
          windowDays: 7,
          windows: HYPE_WINDOWS,
          totals: hypeTotals,
          blocked: hypeBlocked,
          top: hypeTop,
          stations: hypeStations,
        }}
      />
    </div>
  );
}
