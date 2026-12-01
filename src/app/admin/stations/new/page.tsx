import Link from "next/link";
import { asc, eq } from "drizzle-orm";
import { requireAdmin } from "@/lib/auth";
import { db } from "@/lib/db";
import { users } from "@/lib/schema";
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
  // Who this station can be built for. Suspended accounts are left out because
  // the API refuses them: a station nobody can sign in to is not a favour.
  const owners = await db()
    .select({ id: users.id, email: users.email, name: users.name })
    .from(users)
    .where(eq(users.suspended, false))
    .orderBy(asc(users.email));
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2.5 text-3xl font-bold tracking-tight">
            <span aria-hidden className="text-2xl leading-none">➕</span>
            New station
          </h1>
          <p className="mt-1 text-sm text-muted">
            Create a station for any account: pick the owner and an engine (Icecast, Shoutcast, MediaMTX, SRS,
            Red5 Free, Red5 Pro or NGINX RTMP). Ports are auto-allocated from the admin range, the station
            belongs to that account, and you keep full access to it.
          </p>
        </div>
        <Link href="/admin/stations" className="btn btn-ghost !py-1.5 !text-sm">
          All stations
        </Link>
      </div>

      <div className="card max-w-2xl p-6">
        {/* Admin-only page, so every limit is editable here and the station can
            be created on somebody else's account. */}
        <CreateStationForm
          canEditLimits
          engineStatus={engineStatus}
          videoEngineStatuses={videoStatuses}
          owners={owners}
        />
      </div>
    </div>
  );
}
