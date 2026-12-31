import { requireStationOwner } from "@/lib/stations";
import { AutomationRules } from "@/components/automation-rules";

export const dynamic = "force-dynamic";

/**
 * Automations tab: time-based rules for this station (change the public theme,
 * queue a playlist, or play a liner at a set minute of the station's own time
 * zone). Owner-only, like the other settings tabs; crew members get the 404
 * page. The rules, choices and run history are loaded by the client card from
 * the station's own API (`/api/stations/[id]/automations`).
 */
export default async function AutomationsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { st } = await requireStationOwner(id);
  return <AutomationRules stationId={st.id} />;
}
