import { StationStudio } from "@/components/station-studio";
import { requireStation, canManageStation } from "@/lib/stations";

export const dynamic = "force-dynamic";
export default async function StudioPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { st, user, role } = await requireStation(id);
  return <StationStudio stationId={st.id} userId={user.id} canManage={canManageStation(role)} />;
}
