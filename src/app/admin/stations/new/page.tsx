import Link from "next/link";
import { requireAdmin } from "@/lib/auth";
import { CreateStationForm } from "@/components/station-controls";
import { engineStatuses } from "@/lib/streams";
import { videoEngineStatuses } from "@/lib/video";

export const dynamic = "force-dynamic";

export default async function AdminNewStationPage() {
  await requireAdmin();
  // Probe the audio engines once, on the server, so the form cannot offer a
  // choice this host cannot start.
  const engineStatus = engineStatuses();
  const videoStatuses = videoEngineStatuses();
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2.5 text-3xl font-bold tracking-tight">
            <span aria-hidden className="text-2xl leading-none">➕</span>
            New station
          </h1>
          <p className="mt-1 text-sm text-muted">
            Pick an engine (Icecast, Shoutcast, MediaMTX, SRS, Red5 Free, Red5 Pro or NGINX RTMP) — ports are auto-allocated
            from the admin range and the station opens in your dashboard.
          </p>
        </div>
        <Link href="/admin/stations" className="btn btn-ghost !py-1.5 !text-sm">
          All stations
        </Link>
      </div>

      <div className="card max-w-2xl p-6">
        {/* Admin-only page, so every limit is editable here. */}
        <CreateStationForm canEditLimits engineStatus={engineStatus} videoEngineStatuses={videoStatuses} />
      </div>
    </div>
  );
}
