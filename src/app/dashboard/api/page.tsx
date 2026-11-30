import { headers } from "next/headers";
import { requireUser } from "@/lib/auth";
import { getApiBaseUrl, listApiKeys, ownedStations } from "@/lib/apikeys";
import { parseScopes, resolveApiBaseUrl, scopesLabel, maskedApiKey } from "@/lib/api-console-shared";
import { panelOrigin } from "@/lib/panel-origin";
import { ApiConsole, type ApiKeyRow } from "@/components/api-console";
import { PushConsole } from "@/components/push-console";
import {
  listPushDevices,
  pushDeviceView,
  pushSendView,
  pushTransport,
  pushTransportNote,
  recentPushNotifications,
} from "@/lib/push";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "API console — LetsStreamIt",
  description: "Keys, the URL to call, the calls they authorise, and your app's push devices.",
};

/**
 * The account's API console.
 *
 * Server-rendered on purpose: the key list, the station options and the base
 * URL are all one database read plus the request's host, so the page arrives
 * complete — no spinner, and the URL shown is the URL this request actually
 * came in on (which is the correct default for a panel behind a proxy).
 *
 * Only the *masked* prefix of each key can be rendered here; the plaintext
 * exists once, in the response to creating one (see `ApiConsole`).
 */
export default async function ApiConsolePage() {
  const user = await requireUser();
  const [keys, stations, custom, devices] = await Promise.all([
    listApiKeys(user.id),
    ownedStations(user.id),
    getApiBaseUrl(user.id),
    listPushDevices(user.id),
  ]);
  // The account's own stations' sends; an admin sees the panel's. Rendered here
  // rather than fetched by the browser, so the section arrives complete — and an
  // account with no stations gets an empty list, never somebody else's sends.
  const sends = await recentPushNotifications(
    user.role === "admin"
      ? { limit: 25 }
      : { stationIds: stations.map((st) => st.id), limit: 25 }
  );

  const origin = panelOrigin((await headers()).get("host"));
  const defaultBaseUrl = resolveApiBaseUrl("", origin);

  const rows: ApiKeyRow[] = keys.map((k) => ({
    id: k.id,
    name: k.name,
    masked: maskedApiKey(k.prefix),
    scopes: parseScopes(k.scopes),
    scopesLabel: scopesLabel(k.scopes),
    stationId: k.stationId,
    stationName: k.stationName ?? null,
    lastUsedAt: k.lastUsedAt ? k.lastUsedAt.toISOString() : null,
    createdAt: k.createdAt ? k.createdAt.toISOString() : null,
  }));

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div>
        <h1 className="flex items-center gap-2.5 text-3xl font-bold tracking-tight">
          <span aria-hidden className="text-2xl leading-none">🔑</span>
          API console
        </h1>
        <p className="mt-1 text-sm text-muted">
          Call your stations&apos; data from your own site, bot or app: one URL, one key, and the
          calls it authorises. Signed in as {user.email}.
        </p>
      </div>

      <ApiConsole
        initialKeys={rows}
        stations={stations.map((st) => ({ id: st.id, name: st.name }))}
        initialBaseUrl={resolveApiBaseUrl(custom, origin)}
        initialCustomBaseUrl={custom}
        defaultBaseUrl={defaultBaseUrl}
      />

      <PushConsole
        stations={stations.map((st) => ({ id: st.id, name: st.name }))}
        initialDevices={devices.map(pushDeviceView)}
        initialSends={sends.map(pushSendView)}
        initialTransport={pushTransport()}
        initialTransportNote={pushTransportNote()}
        apiBaseUrl={resolveApiBaseUrl(custom, origin)}
      />
    </div>
  );
}
