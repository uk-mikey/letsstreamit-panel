import { ScheduleManager } from "@/components/schedule-manager";
import { canManageStation, requireStation } from "@/lib/stations";

export const dynamic = "force-dynamic";
export default async function SchedulePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { st, user, role } = await requireStation(id);
  return <ScheduleManager stationId={st.id} userId={user.id} canManage={canManageStation(role)} />;
}
