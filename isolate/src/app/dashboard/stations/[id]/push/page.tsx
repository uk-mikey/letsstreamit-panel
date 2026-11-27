import { headers } from "next/headers";
import { requireStationOwner } from "@/lib/stations";
import { getApiBaseUrl } from "@/lib/apikeys";
import { resolveApiBaseUrl } from "@/lib/api-console-shared";
import { panelOrigin } from "@/lib/panel-origin";
import {
  listPushDevices,
  pushDeviceView,
  pushSendView,
  pushTransport,
  pushTransportNote,
  recentPushNotifications,
} from "@/lib/push";
import { stationScopeWanted } from "@/lib/push-shared";
import { PushConsole } from "@/components/push-console";

export const dynamic = "force-dynamic";

/**
 * Mobile push, for one station.
 *
 * The account-wide console lives at `/dashboard/api`; this is the same console
 * pinned to the radio this page belongs to, because an operator who runs one
 * station should not have to leave its dashboard to reach its listeners —
 * "is my app wired up, and who would hear an announcement" is a question about
 * *this* station.
 *
 * Three things are narrowed, and each of them is the same rule the API applies
 * on a send rather than a second opinion the panel invents:
 *
 *   * the devices, to the installs whose station scope covers this one
 *     (`stationScopeWanted` — the function the fan-out filters with, so a
 *     device that would not receive the push is not listed as if it would);
 *   * the history, to this station's own sends (`recentPushNotifications`);
 *   * the form, which announces to this station's subscribers rather than
 *     choosing a station per message.
 *
 * Ownership-only, like the other tabs that manage a station rather than operate
 * it: a crew member gets the 404 page, exactly as on Settings or Integrations.
 */
export default async function StationPushPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { user, st } = await requireStationOwner(id);

  const [allDevices, sends, custom] = await Promise.all([
    listPushDevices(user.id),
    recentPushNotifications({ stationId: st.id, limit: 25 }),
    getApiBaseUrl(user.id),
  ]);

  // A device set to `*` — every station this panel serves — reaches this one; a
  // device scoped to some other station does not and is left out.
  const devices = allDevices.filter((d) => stationScopeWanted(d.stations, st.id));
  const origin = panelOrigin((await headers()).get("host"));

  return (
    <PushConsole
      stations={[{ id: st.id, name: st.name }]}
      initialDevices={devices.map(pushDeviceView)}
      initialSends={sends.map(pushSendView)}
      initialTransport={pushTransport()}
      initialTransportNote={pushTransportNote()}
      apiBaseUrl={resolveApiBaseUrl(custom, origin)}
      station={{ id: st.id, name: st.name }}
    />
  );
}
