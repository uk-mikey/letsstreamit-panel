import { requireStationOwner } from "@/lib/stations";
import { StationSettingsForm, DeleteStationButton } from "@/components/station-settings";
import { HeadingIcon } from "@/components/heading-icon";

export const dynamic = "force-dynamic";

/** Settings tab: rename, listener cap, mount and delete. */
export default async function StationSettingsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const { user, st } = await requireStationOwner(id);
  // Listener cap, bitrate, HD sound and disk allocation are engine/plan limits:
  // a station owner reads them, a panel administrator sets them.
  const canEditLimits = user.role === "admin";

  return (
    <div className="card p-6">
      <div className="flex items-end justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-bold">
            <HeadingIcon icon="⚙️" />
            Station settings
          </h2>
          <p className="mt-1 text-sm text-muted">Rename the station, review its engine limits, or delete it.</p>
        </div>
        <DeleteStationButton stationId={st.id} name={st.name} />
      </div>
      <div className="mt-4 max-w-md">
        <StationSettingsForm
          stationId={st.id}
          initial={{
            name: st.name,
            maxListeners: st.maxListeners,
            mount: st.mount,
            bitrate: st.bitrate,
            hdAudio: st.hdAudio,
            diskQuotaMb: st.diskQuotaMb,
            crossfade: st.crossfade,
            normalize: st.normalize,
            noRepeatMinutes: st.noRepeatMinutes,
            subscriberOnly: st.subscriberOnly,
            ladder: st.ladder,
            recordShows: st.recordShows,
          }}
          engine={st.engine}
          kind={st.kind}
          canEditLimits={canEditLimits}
        />
      </div>
    </div>
  );
}
