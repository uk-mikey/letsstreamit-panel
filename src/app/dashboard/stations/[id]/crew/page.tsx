import { requireStationOwner } from "@/lib/stations";
import { listCrew } from "@/lib/crew";
import { CrewManager } from "@/components/crew-manager";
import { HeadingIcon } from "@/components/heading-icon";

export const dynamic = "force-dynamic";

/** DJ crew: invite people to operate this station without owning it. */
export default async function StationCrewPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { st } = await requireStationOwner(id);
  const crew = await listCrew(st.id);

  return (
    <div className="card p-6">
      <h2 className="flex items-center gap-2 font-bold">
        <HeadingIcon icon="👥" />
        DJ crew
      </h2>
      <p className="mt-1 text-sm text-muted">
        Share the controls with the DJs who broadcast on {st.name}. They can run the library, the
        schedule and the AutoDJ and go live from their own account — your settings, branding and
        billing stay yours.
      </p>
      <div className="mt-5">
        <CrewManager
          stationId={st.id}
          initial={crew.map((m) => ({
            id: m.id,
            email: m.email,
            pending: m.pending,
            invitedAt: m.invitedAt.toISOString(),
            hasAccount: !!m.userId,
          }))}
        />
      </div>
    </div>
  );
}
