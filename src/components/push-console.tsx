"use client";

import { useCallback, useState } from "react";
import { Alert, CopyButton, Field } from "@/components/ui";
// Type-only: the shape lives with the server module that builds it, and `import
// type` is erased, so no database code reaches the browser.
import type { PushSendRow } from "@/lib/push";
import { PUSH_AUDIENCES, PUSH_EVENTS, PUSH_PATH, type PushAudience } from "@/lib/push-shared";
import { HeadingIcon } from "@/components/heading-icon";

export type PushDeviceView = {
  id: string;
  platform: string;
  app: string | null;
  deviceName: string | null;
  appVersion: string | null;
  token: string;
  /** What the app declared at registration: a provider, or `auto`. */
  provider: string;
  /** What actually delivers to it, given the credentials this panel has. */
  providerResolved: string;
  events: string[] | "*";
  stations: string[] | "*";
  enabled: boolean;
  /** The last refusal from the push service — a dead token says so here. */
  lastError: string | null;
  lastErrorAt: string | null;
  lastSeenAt: string | null;
  createdAt: string | null;
};

/** The panel's name for one send row — the API's own shape (see pushSendView). */
export type SendRow = PushSendRow;

type SendSummary = {
  ok: boolean;
  targeted: number;
  delivered: number;
  failed: number;
  status: string;
  transport: string;
  detail: string;
};

type Props = {
  stations: { id: string; name: string }[];
  initialDevices: PushDeviceView[];
  /** The newest sends, rendered server-side so the section is complete on the
   * first paint — and so this component needs no fetch-on-mount at all. */
  initialSends: SendRow[];
  initialTransport: string;
  initialTransportNote: string;
  /** The account's API base, rendered server-side so the snippet is complete on
   * the first paint (and identical on both sides of hydration). */
  apiBaseUrl: string;
  /**
   * Station-dashboard mode (`/dashboard/stations/<id>/push`): the console is
   * pinned to one radio — its devices, its history, and a message sent from its
   * own page. Left out on `/dashboard/api`, where the console is the account's
   * and the station is chosen per message.
   */
  station?: { id: string; name: string };
};

const PLATFORM_LABELS: Record<string, string> = {
  ios: "iOS",
  android: "Android",
  web: "Web",
  unknown: "Unknown",
};

/** The two services a device can be delivered through. */
const PROVIDER_LABELS: Record<string, string> = {
  fcm: "FCM",
  apns: "APNs",
};

function listLabel(value: string[] | "*", every: string): string {
  if (value === "*") return every;
  if (value.length === 0) return "Nothing";
  return value.join(", ");
}

/**
 * The mobile app's push section of the API console (`/dashboard/api`).
 *
 * It talks to the same `/api/v1/push/*` routes the app and a customer's server
 * do, with the signed-in session as its credential — so what this screen shows
 * is not a private admin view of the feature, it is the API answering one more
 * caller. That is also how the panel proves the endpoints are usable: registering
 * a device through the app shows up here, and a test push sent here arrives on
 * that phone.
 *
 * The one thing it cannot do is register a listener's phone: only the app holds a
 * device token. So the screen's job is to show what the app registered, to let an
 * operator pause or remove a device, and to send a message to their own devices to
 * prove the wiring end to end.
 *
 * Two homes, one component. `/dashboard/api` renders it for the whole account;
 * a station's own dashboard renders it with `station` set, which narrows the
 * device list to the installs that cover that radio, reads that radio's history
 * and offers an audience to announce to — because an operator who runs one
 * station should not have to leave it to reach its listeners.
 */
export function PushConsole({
  stations,
  initialDevices,
  initialSends,
  initialTransport,
  initialTransportNote,
  apiBaseUrl,
  station,
}: Props) {
  // Pinned to a station, every list is narrowed to it. A device whose scope is
  // `"*"` — every station the panel serves — covers this one too.
  const scopeId = station?.id ?? "";
  const coversScope = useCallback(
    (d: PushDeviceView) => !scopeId || d.stations === "*" || d.stations.includes(scopeId),
    [scopeId]
  );

  const [devices, setDevices] = useState<PushDeviceView[]>(() => initialDevices.filter(coversScope));
  const [transport, setTransport] = useState(initialTransport);
  const [transportNote, setTransportNote] = useState(initialTransportNote);
  const [sends, setSends] = useState<SendRow[]>(initialSends);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  const [stationId, setStationId] = useState(scopeId || stations[0]?.id || "");
  const [audience, setAudience] = useState<PushAudience>("test");
  const [event, setEvent] = useState("announcement");
  const [title, setTitle] = useState("Test from LetsStreamIt");
  const [body, setBody] = useState("If your phone shows this, the app's push is wired up end to end.");
  const [result, setResult] = useState<SendSummary | null>(null);

  /**
   * Re-read both lists from the API, after a change this page made. There is no
   * fetch on mount: the server already rendered both lists, and a page reload is
   * how a *different* device's registration shows up here.
   */
  const reload = useCallback(async () => {
    try {
      const [devicesRes, sendsRes] = await Promise.all([
        fetch(`${PUSH_PATH}/devices`, { cache: "no-store" }),
        fetch(
          // One station reads its own history (and gets the reachable count back);
          // the account's console reads every station it may send about.
          scopeId ? `${PUSH_PATH}/notifications?stationId=${scopeId}` : `${PUSH_PATH}/notifications`,
          { cache: "no-store" }
        ),
      ]);
      const devicesData = await devicesRes.json();
      if (devicesRes.ok) {
        setDevices((devicesData.devices ?? []).filter(coversScope));
        setTransport(devicesData.transport ?? "log");
        setTransportNote(devicesData.transportNote ?? "");
      }
      const sendsData = await sendsRes.json();
      if (sendsRes.ok) setSends(sendsData.sends ?? []);
    } catch {
      setError("Network error — the list below may be out of date.");
    }
  }, [coversScope, scopeId]);

  async function patchDevice(id: string, patch: Record<string, unknown>, label: string) {
    setBusy(id);
    setError(null);
    setOk(null);
    try {
      const res = await fetch(`${PUSH_PATH}/devices/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (!res.ok) setError(data.error || "That change did not go through.");
      else {
        setOk(`${label} — the app sees it the next time it syncs.`);
        await reload();
      }
    } catch {
      setError("Network error — the change was not saved.");
    }
    setBusy(null);
  }

  async function removeDevice(id: string) {
    setBusy(id);
    setError(null);
    setOk(null);
    try {
      const res = await fetch(`${PUSH_PATH}/devices/${id}`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error || "That device could not be removed.");
      } else {
        setOk("Device removed — it will receive nothing more from this panel.");
        await reload();
      }
    } catch {
      setError("Network error — the device may still be registered.");
    }
    setBusy(null);
  }

  async function sendTest(e: React.FormEvent) {
    e.preventDefault();
    setBusy("send");
    setError(null);
    setOk(null);
    setResult(null);
    try {
      const res = await fetch(`${PUSH_PATH}/notifications`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          stationId: stationId || undefined,
          event,
          title,
          body,
          audience,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "That push was refused.");
      } else {
        setResult(data as SendSummary);
        await reload();
      }
    } catch {
      setError("Network error — no push was sent.");
    }
    setBusy(null);
  }

  const registerSnippet = [
    `curl -X POST "${apiBaseUrl}/push/devices" \\`,
    `  -H "Authorization: Bearer <YOUR_API_KEY>" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -d '{"token":"<device token>","platform":"android","provider":"fcm","events":["station_live"]}'`,
  ].join("\n");

  return (
    <section className="card p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-bold">
            <HeadingIcon icon="🔔" />
            Mobile push
          </h2>
          <p className="mt-1 max-w-2xl text-sm text-muted">
            {station
              ? `The listener app registers each install and subscribes it to the notifications it wants; this panel then reaches those phones when ${station.name} goes live, a show is due, a request comes round — or when you send something from here. This is ${station.name}'s own view: its devices, its sends, its wiring.`
              : "Your listener app registers each install here and subscribes it to the notifications it wants; this panel then reaches those phones when a station goes live, a show is due, a request comes round — or when you send something by hand."}
          </p>
        </div>
        <span className={`badge ${transport === "log" ? "badge-ember" : "badge-ok"}`}>
          {transport === "log" ? "recording only" : `delivering · ${transport}`}
        </span>
      </div>

      <p className="mt-3 rounded-lg border border-edge bg-raised px-3 py-2 text-xs text-muted">
        {transportNote}
      </p>

      {error ? <div className="mt-3"><Alert>{error}</Alert></div> : null}
      {ok ? <div className="mt-3"><Alert kind="ok">{ok}</Alert></div> : null}

      {/* ------------------------------------------------------------ devices */}
      <h3 className="mt-6 flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-muted">
        <HeadingIcon icon="📱" className="text-sm" />
        {station ? `Devices subscribed to ${station.name}` : "Registered devices"}
      </h3>
      <div className="mt-3 overflow-x-auto">
        <table className="data w-full">
          <thead>
            <tr>
              <th>Device</th>
              <th>Delivered through</th>
              <th>Notifications</th>
              <th>Stations</th>
              <th>Last seen</th>
              <th aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {devices.map((d) => (
              <tr key={d.id}>
                <td>
                  <strong>{PLATFORM_LABELS[d.platform] ?? d.platform}</strong>
                  {d.deviceName ? <span className="block text-xs text-muted">{d.deviceName}</span> : null}
                  <span className="code text-xs">{d.token}</span>
                  {d.enabled ? null : <span className="badge badge-error ml-2">paused</span>}
                </td>
                <td className="text-sm">
                  <span className={`badge ${transport === "log" ? "" : "badge-ok"}`}>
                    {PROVIDER_LABELS[d.providerResolved] ?? d.providerResolved}
                  </span>
                  {d.provider !== "auto" && d.provider !== d.providerResolved ? (
                    <span className="mt-1 block text-xs text-muted">app asked for {d.provider}</span>
                  ) : null}
                  {d.lastError ? <span className="mt-1 block text-xs text-ember">{d.lastError}</span> : null}
                </td>
                <td className="text-sm">{listLabel(d.events, "Everything")}</td>
                <td className="text-sm">{listLabel(d.stations, "Every station")}</td>
                <td className="text-sm text-muted">
                  {d.lastSeenAt ? new Date(d.lastSeenAt).toLocaleString() : "never"}
                </td>
                <td className="whitespace-nowrap text-right">
                  <button
                    type="button"
                    className="btn btn-ghost !py-1 !text-xs"
                    disabled={busy === d.id}
                    onClick={() =>
                      patchDevice(
                        d.id,
                        { enabled: !d.enabled },
                        d.enabled ? "Notifications paused" : "Notifications resumed"
                      )
                    }
                  >
                    {d.enabled ? "Pause" : "Resume"}
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger !ml-2 !py-1 !text-xs"
                    disabled={busy === d.id}
                    onClick={() => removeDevice(d.id)}
                  >
                    {busy === d.id ? "Removing…" : "Remove"}
                  </button>
                </td>
              </tr>
            ))}
            {devices.length === 0 ? (
              <tr>
                <td colSpan={6} className="text-muted">
                  {station
                    ? `No device covers ${station.name} yet. The app registers one on launch — the call below is all it takes — and a device set to every station shows up here too.`
                    : "No device yet. The app registers one on launch — the call is below, and a signed-in listener can make it from their own account. You can also send the app's token here with any of your keys."}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>

      <div className="mt-4">
        <div className="flex items-center justify-between gap-2">
          <div className="text-sm font-semibold">How the app registers a device</div>
          <CopyButton value={registerSnippet} label="Copy" />
        </div>
        <pre className="codeblock text-xs">{registerSnippet}</pre>
        <p className="mt-2 text-xs text-muted">
          <span className="code">provider</span> is <span className="code">fcm</span>,{" "}
          <span className="code">apns</span> or <span className="code">auto</span> — the same phone
          hands Apple and Google different tokens, so an app that knows which push library it uses
          should say so. Events: {PUSH_EVENTS.map((e) => e.id).join(", ")}. Send{" "}
          <span className="code">&quot;*&quot;</span> for all of them, now and in future versions.
        </p>
      </div>

      {/* ------------------------------------------- a message from this page */}
      <h3 className="mt-6 flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-muted">
        <HeadingIcon icon="📤" className="text-sm" />
        {station ? `Send a push from ${station.name}` : "Send a test push"}
      </h3>
      <p className="mt-1 text-sm text-muted">
        {station && audience !== "test" ? (
          <>
            Goes to the phones that are set to receive <strong>{station.name}</strong> and this kind
            of notification. A send that reaches nobody is still recorded below, with the reason.
          </>
        ) : (
          <>
            Goes to <strong>your own</strong> registered devices only — no listener is notified. This
            is how you prove the wiring before announcing anything.
          </>
        )}
      </p>
      <form onSubmit={sendTest} className="mt-4 grid gap-3 sm:grid-cols-2">
        {station ? (
          <>
            <Field label="Station" hint="The radio this dashboard manages.">
              <div className="input flex items-center text-muted">{station.name}</div>
            </Field>
            <Field label="Audience" hint="Who the message reaches.">
              <select
                className="input"
                value={audience}
                onChange={(e) => setAudience(e.target.value as PushAudience)}
              >
                {PUSH_AUDIENCES.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label}
                  </option>
                ))}
              </select>
            </Field>
          </>
        ) : (
          <Field label="Station" hint="Named in the payload the app receives.">
            <select className="input" value={stationId} onChange={(e) => setStationId(e.target.value)}>
              {stations.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
              {stations.length === 0 ? <option value="">No stations yet</option> : null}
            </select>
          </Field>
        )}
        <Field label="Event" hint="Which notification type this counts as.">
          <select className="input" value={event} onChange={(e) => setEvent(e.target.value)}>
            {PUSH_EVENTS.map((e) => (
              <option key={e.id} value={e.id}>
                {e.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Title">
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} required />
        </Field>
        <Field label="Body">
          <input className="input" value={body} onChange={(e) => setBody(e.target.value)} maxLength={500} />
        </Field>
        <div className="sm:col-span-2">
          <button className="btn btn-primary" type="submit" disabled={busy === "send"}>
            {busy === "send" ? "Sending…" : audience === "test" ? "Send test push" : "Send push"}
          </button>
        </div>
      </form>

      {result ? (
        <div className="mt-4 rounded-lg border border-edge bg-raised p-4">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`badge ${result.delivered > 0 ? "badge-ok" : "badge-ember"}`}>
              {result.delivered > 0 ? `${result.delivered} delivered` : result.status}
            </span>
            <span className="text-sm text-muted">
              targeted {result.targeted} · delivered {result.delivered} · failed {result.failed} · via{" "}
              {result.transport}
            </span>
          </div>
          {result.detail ? <p className="mt-2 text-sm text-muted">{result.detail}</p> : null}
        </div>
      ) : null}

      {/* ------------------------------------------------------------ history */}
      <h3 className="mt-6 flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-muted">
        <HeadingIcon icon="📜" className="text-sm" />
        {station ? `What this panel pushed about ${station.name}` : "What this panel pushed"}
      </h3>
      <div className="mt-3 overflow-x-auto">
        <table className="data w-full">
          <thead>
            <tr>
              <th>When</th>
              <th>Event</th>
              <th>Message</th>
              <th>Targets</th>
              <th>Transport</th>
            </tr>
          </thead>
          <tbody>
            {sends.map((s) => (
              <tr key={s.id}>
                <td className="whitespace-nowrap text-sm text-muted">
                  {s.createdAt ? new Date(s.createdAt).toLocaleString() : "—"}
                </td>
                <td className="text-sm">{s.event}</td>
                <td className="text-sm">
                  <strong>{s.title}</strong>
                  {s.body ? <span className="block text-xs text-muted">{s.body}</span> : null}
                  {s.detail ? <span className="block text-xs text-muted">{s.detail}</span> : null}
                </td>
                <td className="text-sm">
                  {s.targeted} target{s.targeted === 1 ? "" : "s"} · {s.delivered} delivered
                  {s.failed ? ` · ${s.failed} failed` : ""}
                </td>
                <td className="text-sm">
                  <span className={`badge ${s.transport === "log" ? "" : "badge-ok"}`}>{s.transport}</span>
                </td>
              </tr>
            ))}
            {sends.length === 0 ? (
              <tr>
                <td colSpan={5} className="text-muted">
                  {station
                    ? `Nothing has been pushed about ${station.name} yet. Its stream starting, a show reminder and a request coming round all appear here as they happen.`
                    : "Nothing has been sent yet. A station going live, a show reminder and a request coming round all appear here as they happen."}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </section>
  );
}
