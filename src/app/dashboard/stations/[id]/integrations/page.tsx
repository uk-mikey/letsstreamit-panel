import Link from "next/link";
import { revalidatePath } from "next/cache";
import { requireStationOwner } from "@/lib/stations";
import { deleteApiKey, listApiKeys } from "@/lib/apikeys";
import { maskedApiKey } from "@/lib/api-console-shared";
import {
  deliveryStats,
  deliveryViews,
  listWebhooks,
  recentDeliveries,
  webhookViews,
} from "@/lib/webhooks";
import { RelayManager } from "@/components/relay-manager";
import { SpotCampaigns } from "@/components/spot-campaigns";
import { SimulcastCard } from "@/components/simulcast-card";
import { ChatBotCard } from "@/components/chat-bot-card";
import { WebhookManager } from "@/components/webhook-manager";
import { MusicPlatformsCard } from "@/components/music-platforms-card";
import { StationTransferCard } from "@/components/station-transfer";
import { HeadingIcon } from "@/components/heading-icon";

export const dynamic = "force-dynamic";

/**
 * Integrations tab (F1/F2/F3/F5/F20): podcast RSS + calendar feeds, QR
 * poster, OBS overlay URL, outbound webhooks and public API keys.
 */
export default async function IntegrationsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { user, st } = await requireStationOwner(id);
  const [hooks, keys] = await Promise.all([listWebhooks(st.id), listApiKeys(user.id)]);
  const [hookStats, deliveries] = await Promise.all([
    deliveryStats(hooks.map((h) => h.id)),
    recentDeliveries(st.id, 20),
  ]);
  const back = `/dashboard/stations/${st.id}/integrations`;

  async function removeKey(formData: FormData) {
    "use server";
    const { user: u } = await requireStationOwner(id);
    const keyId = String(formData.get("keyId") || "");
    if (keyId) await deleteApiKey(u.id, keyId);
    revalidatePath(back);
  }

  return (
    <div className="space-y-6">
      <div className="grid gap-6">
        <div className="card p-6">
          <h2 className="flex items-center gap-2 font-bold">
            <HeadingIcon icon="🎙️" />
            Podcast &amp; feeds
          </h2>
          <p className="mt-1 text-sm text-muted">
            Everything listeners and tools can subscribe to. The podcast feed turns your track
            history into an RSS feed.
          </p>
          <ul className="mt-4 space-y-2 text-sm">
            <li className="flex flex-wrap items-center justify-between gap-2">
              <span>Podcast RSS (recently played)</span>
              <a className="btn btn-ghost !py-1 !text-xs" href={`/api/stations/${st.id}/podcast`}>Open feed</a>
            </li>
            <li className="flex flex-wrap items-center justify-between gap-2">
              <span>Schedule calendar (.ics)</span>
              <a className="btn btn-ghost !py-1 !text-xs" href={`/api/stations/${st.id}/schedule.ics`}>Subscribe</a>
            </li>
            <li className="flex flex-wrap items-center justify-between gap-2">
              <span>Now-playing API (JSON)</span>
              <a className="btn btn-ghost !py-1 !text-xs" href={`/api/v1/stations/${st.id}`}>Open JSON</a>
            </li>
            <li className="flex flex-wrap items-center justify-between gap-2">
              <span>Episode archive (recorded shows)</span>
              <a className="btn btn-ghost !py-1 !text-xs" href={`/s/${st.slug || st.id}/episodes`} target="_blank" rel="noreferrer">Open</a>
            </li>
            <li className="flex flex-wrap items-center justify-between gap-2">
              <span>Public now-playing page (requests + tips)</span>
              <a className="btn btn-ghost !py-1 !text-xs" href={`/s/${st.slug || st.id}/now-playing`} target="_blank" rel="noreferrer">Open</a>
            </li>
            <li className="flex flex-wrap items-center justify-between gap-2">
              <span>OBS browser-source overlay</span>
              <a className="btn btn-ghost !py-1 !text-xs" href={`/overlay/${st.id}`} target="_blank" rel="noreferrer">Preview</a>
            </li>
          </ul>
          <div className="mt-5 flex items-start gap-4">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={`/api/stations/${st.id}/qr`}
              alt="QR code linking to the station page"
              className="h-28 w-28 rounded-lg border border-edge bg-white p-1.5"
            />
            <div>
              <div className="text-sm font-semibold">Station QR poster</div>
              <p className="mt-1 text-sm text-muted">
                Scan to open the station page — print it on flyers or show it on stream.
              </p>
            </div>
          </div>
        </div>

        <div className="card p-6">
          <WebhookManager
            stationId={st.id}
            initialHooks={webhookViews(hooks, hookStats)}
            initialDeliveries={deliveryViews(deliveries)}
          />
        </div>
      </div>

      <MusicPlatformsCard station={st} back={back} />

      <RelayManager stationId={st.id} />

      {/* Sponsorship campaigns: flight dates, dayparts and caps for the AutoDJ's
          spots, with the proof-of-play counts the caps are enforced against. */}
      <SpotCampaigns stationId={st.id} />

      {/* Network show: carry another station on this account over this mount. */}
      <SimulcastCard stationId={st.id} />

      {/* DJ chat bot: /nowplaying, /listeners and /skip from Telegram or Discord. */}
      <ChatBotCard stationId={st.id} />

      {/* Portable station packages: export, publish to another panel, import. */}
      <StationTransferCard stationId={st.id} />

      <div className="card p-6">
        <h2 className="flex items-center gap-2 font-bold">
          <HeadingIcon icon="🔑" />
          API keys
        </h2>
        <p className="mt-1 text-sm text-muted">
          Keys are created on your <strong>API console</strong>, which shows the key once so you can
          copy it — this panel keeps only a hash and cannot display it again. Use one as{" "}
          <span className="code">Authorization: Bearer lsi_…</span> against the public API.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Link href="/dashboard/api" className="btn btn-primary !py-1.5 !text-sm">
            Create a key →
          </Link>
          <span className="text-xs text-muted">
            The console also lists every call and lets you try it.
          </span>
        </div>
        <div className="mt-4 overflow-x-auto">
          <table className="data w-full">
            <thead>
              <tr><th>Name</th><th>Key</th><th>Scope</th><th>Last used</th><th aria-label="Actions" /></tr>
            </thead>
            <tbody>
              {keys.map((k) => (
                <tr key={k.id}>
                  <td>{k.name}</td>
                  <td className="code">{maskedApiKey(k.prefix)}</td>
                  <td>{k.stationId ? "one station" : "all stations"}</td>
                  <td className="text-sm text-muted">
                    {k.lastUsedAt ? new Date(k.lastUsedAt).toLocaleString() : "never"}
                  </td>
                  <td className="text-right">
                    <form action={removeKey}>
                      <input type="hidden" name="keyId" value={k.id} />
                      <button className="btn btn-danger !py-1 !text-xs" type="submit">Revoke</button>
                    </form>
                  </td>
                </tr>
              ))}
              {keys.length === 0 ? <tr><td colSpan={5} className="text-muted">No API keys yet.</td></tr> : null}
            </tbody>
          </table>
        </div>
        <div className="codeblock mt-4 overflow-x-auto text-xs">{`curl -H "Authorization: Bearer lsi_…" \\
  ${""}https://your-server/api/v1/stations/${st.id}`}</div>      </div>
    </div>
  );
}
