"use client";

import { useState } from "react";
import { Alert, CopyButton, Field } from "@/components/ui";
import { HeadingIcon } from "@/components/heading-icon";
import {
  WEBHOOK_EVENTS,
  type DeliveryView,
  type WebhookEvent,
  type WebhookView,
} from "@/lib/webhook-shared";

type TestResult = {
  ok: boolean;
  status: number | null;
  durationMs: number;
  response: string | null;
  error: string | null;
  attempts: number;
};

function fmtWhen(iso: string | null): string {
  if (!iso) return "never";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "never";
  return d.toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function shortUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname}`.replace(/\/$/, "");
  } catch {
    return url;
  }
}

/**
 * Webhook setup: URL + secret + which events, a one-click test delivery that
 * reports what the receiver actually answered, and the delivery log (including
 * retries) so a broken endpoint is diagnosable from here.
 */
export function WebhookManager({
  stationId,
  initialHooks,
  initialDeliveries,
}: {
  stationId: string;
  initialHooks: WebhookView[];
  initialDeliveries: DeliveryView[];
}) {
  const [hooks, setHooks] = useState<WebhookView[]>(initialHooks);
  const [deliveries, setDeliveries] = useState<DeliveryView[]>(initialDeliveries);
  const [url, setUrl] = useState("");
  const [secret, setSecret] = useState("");
  const [events, setEvents] = useState<WebhookEvent[]>(["track"]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [testing, setTesting] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, TestResult>>({});

  function apply(data: { hooks?: WebhookView[]; deliveries?: DeliveryView[] }) {
    if (data.hooks) setHooks(data.hooks);
    if (data.deliveries) setDeliveries(data.deliveries);
  }

  async function send(path: string, init: RequestInit): Promise<Record<string, unknown> | null> {
    setError(null);
    setNote(null);
    try {
      const res = await fetch(`/api/stations/${stationId}/webhooks${path}`, init);
      const data = (await res.json()) as Record<string, unknown>;
      if (!res.ok) {
        setError(typeof data.error === "string" ? data.error : "Something went wrong.");
        return null;
      }
      return data;
    } catch {
      setError("Network error.");
      return null;
    }
  }

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const data = await send("", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url, events, secret }),
    });
    if (data) {
      apply(data as { hooks?: WebhookView[]; deliveries?: DeliveryView[] });
      setUrl("");
      setSecret("");
      setEvents(["track"]);
      setNote("Webhook added — send it a test to confirm the endpoint answers.");
    }
    setBusy(false);
  }

  async function patch(hook: WebhookView, changes: Record<string, unknown>) {
    setBusy(true);
    const data = await send("", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ webhookId: hook.id, ...changes }),
    });
    if (data) apply(data as { hooks?: WebhookView[]; deliveries?: DeliveryView[] });
    setBusy(false);
  }

  async function remove(hook: WebhookView) {
    setBusy(true);
    const data = await send(`?webhookId=${encodeURIComponent(hook.id)}`, { method: "DELETE" });
    if (data) {
      apply(data as { hooks?: WebhookView[]; deliveries?: DeliveryView[] });
      setNote("Webhook removed.");
    }
    setBusy(false);
  }

  async function test(hook: WebhookView) {
    setTesting(hook.id);
    setError(null);
    setNote(null);
    const data = await send("/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ webhookId: hook.id }),
    });
    if (data) {
      const delivery = data.delivery as TestResult;
      setTestResults((prev) => ({ ...prev, [hook.id]: delivery }));
      apply(data as { hooks?: WebhookView[]; deliveries?: DeliveryView[] });
      setNote(
        delivery.ok
          ? `Test delivered — the endpoint answered ${delivery.status ?? "OK"} in ${delivery.durationMs} ms.`
          : `Test failed after ${delivery.attempts} attempt${delivery.attempts === 1 ? "" : "s"}: ${delivery.error ?? "no answer"}.`
      );
    }
    setTesting(null);
  }

  function toggleEvent(hook: WebhookView, id: WebhookEvent) {
    const next = hook.events.includes(id)
      ? hook.events.filter((e) => e !== id)
      : [...hook.events, id];
    void patch(hook, { events: next.length > 0 ? next : ["track"] });
  }

  return (
    <div className="space-y-5">
      <div>
        <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="🪝" />Outbound webhooks</h2>
        <p className="mt-1 text-sm text-muted">
          POST station events to Discord, Telegram, Slack-compatible endpoints or any URL. Discord
          and Telegram get their own message shape; everything else receives the full JSON event.
          Add a secret and every request carries an <span className="code">X-Lsi-Signature</span>{" "}
          HMAC-SHA256 of the body.
        </p>
      </div>

      {error ? <Alert>{error}</Alert> : null}
      {note ? <Alert kind="ok">{note}</Alert> : null}

      <form onSubmit={add} className="space-y-3 rounded-lg border border-edge bg-panel/40 p-4">
        <Field label="Endpoint URL" hint="Must be an absolute http(s) URL.">
          <input
            className="input"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://discord.com/api/webhooks/…"
            spellCheck={false}
            required
          />
        </Field>
        <Field label="Secret (optional)" hint="Signs generic JSON payloads; leave empty for Discord/Telegram.">
          <input
            className="input"
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            placeholder="shared secret"
            spellCheck={false}
            autoComplete="off"
          />
        </Field>
        <div className="flex flex-wrap gap-4">
          {WEBHOOK_EVENTS.map((e) => (
            <label key={e.id} className="flex items-center gap-2 text-sm" title={e.hint}>
              <input
                type="checkbox"
                className="h-4 w-4 accent-[var(--ember-500)]"
                checked={events.includes(e.id)}
                onChange={() =>
                  setEvents((prev) =>
                    prev.includes(e.id) ? prev.filter((x) => x !== e.id) : [...prev, e.id]
                  )
                }
              />
              {e.label}
            </label>
          ))}
        </div>
        <button className="btn btn-primary" disabled={busy || url.trim().length === 0}>
          {busy ? "Saving…" : "Add webhook"}
        </button>
      </form>

      <ul className="space-y-3">
        {hooks.length === 0 ? (
          <li className="text-sm text-muted">No webhooks yet.</li>
        ) : (
          hooks.map((hook) => {
            const result = testResults[hook.id];
            return (
              <li key={hook.id} className="rounded-lg border border-edge bg-panel/40 p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        className={`badge ${hook.enabled ? "badge-ok" : "badge-stopped"}`}
                        title={hook.enabled ? "Enabled" : "Disabled"}
                      >
                        {hook.enabled ? "Enabled" : "Disabled"}
                      </span>
                      <span className="truncate font-mono text-xs" title={hook.url}>
                        {shortUrl(hook.url)}
                      </span>
                      {hook.hasSecret ? (
                        <span className="badge badge-ember" title="Payloads are HMAC-signed">
                          signed
                        </span>
                      ) : null}
                    </div>
                    <div className="mt-1.5 text-xs text-muted">
                      {hook.delivered} delivered · {hook.failed} failed attempt
                      {hook.failed === 1 ? "" : "s"} · last {fmtWhen(hook.lastFiredAt)}
                      {hook.lastStatus ? ` (${hook.lastStatus})` : ""}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      className="btn btn-ghost !py-1 !px-2 !text-xs"
                      disabled={testing === hook.id}
                      onClick={() => void test(hook)}
                    >
                      {testing === hook.id ? "Sending…" : "Send test"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost !py-1 !px-2 !text-xs"
                      disabled={busy}
                      onClick={() => void patch(hook, { enabled: !hook.enabled })}
                    >
                      {hook.enabled ? "Disable" : "Enable"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger !py-1 !px-2 !text-xs"
                      disabled={busy}
                      onClick={() => void remove(hook)}
                    >
                      Delete
                    </button>
                  </div>
                </div>

                <div className="mt-3 flex flex-wrap gap-2">
                  {WEBHOOK_EVENTS.map((e) => {
                    const on = hook.events.includes(e.id);
                    return (
                      <button
                        key={e.id}
                        type="button"
                        title={e.hint}
                        disabled={busy}
                        onClick={() => toggleEvent(hook, e.id)}
                        className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold transition ${
                          on
                            ? "border-ember bg-ember/15 text-ember"
                            : "border-edge text-muted hover:text-foreground"
                        }`}
                      >
                        {on ? "✓ " : ""}
                        {e.label}
                      </button>
                    );
                  })}
                </div>

                {result ? (
                  <div className="mt-3 rounded-md border border-edge bg-background/70 px-3 py-2 text-xs">
                    <span className={result.ok ? "text-[#57d98a]" : "text-[#ff8a80]"}>
                      {result.ok ? "Delivered" : "Failed"}
                    </span>{" "}
                    · {result.status ?? "no response"} · {result.durationMs} ms ·{" "}
                    {result.attempts} attempt{result.attempts === 1 ? "" : "s"}
                    {result.response ? (
                      <div className="mt-1 truncate font-mono text-muted" title={result.response}>
                        {result.response}
                      </div>
                    ) : null}
                    {result.error && !result.ok ? (
                      <div className="mt-1 truncate font-mono text-muted">{result.error}</div>
                    ) : null}
                  </div>
                ) : null}
              </li>
            );
          })
        )}
      </ul>

      <div>
        <div className="flex items-center justify-between gap-3">
          <h3 className="flex items-center gap-2 text-sm font-bold"><HeadingIcon icon="📜" className="text-sm" />Delivery log</h3>
          {deliveries.length > 0 ? (
            <CopyButton
              value={JSON.stringify(deliveries, null, 2)}
              label="Copy log (JSON)"
            />
          ) : null}
        </div>
        <div className="mt-2 overflow-x-auto">
          <table className="data w-full text-sm">
            <thead>
              <tr>
                <th className="text-left">When</th>
                <th className="text-left">Event</th>
                <th className="text-left">Result</th>
                <th className="text-left">Endpoint</th>
                <th className="text-left">Answer</th>
              </tr>
            </thead>
            <tbody>
              {deliveries.length === 0 ? (
                <tr>
                  <td colSpan={5} className="text-muted">
                    Nothing delivered yet — use “Send test” to check a webhook, or wait for the next
                    track change.
                  </td>
                </tr>
              ) : (
                deliveries.map((d) => (
                  <tr key={d.id} className={d.ok ? undefined : "text-[#ff8a80]"}>
                    <td className="whitespace-nowrap text-xs text-muted">{fmtWhen(d.at)}</td>
                    <td className="whitespace-nowrap text-xs">
                      {d.event}
                      {d.attempt > 1 ? ` · retry ${d.attempt}` : ""}
                    </td>
                    <td className="whitespace-nowrap text-xs">
                      {d.ok ? "✓" : "✕"} {d.status ?? "—"}
                      {d.durationMs !== null ? ` · ${d.durationMs} ms` : ""}
                    </td>
                    <td className="max-w-[14rem] truncate font-mono text-[11px] text-muted" title={d.url}>
                      {shortUrl(d.url)}
                    </td>
                    <td className="max-w-[18rem] truncate font-mono text-[11px] text-muted" title={d.response ?? d.error ?? ""}>
                      {d.response ?? d.error ?? "—"}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-xs text-muted">
          A failed delivery is retried once after 0.4s; each attempt gets up to 5 seconds, and every
          attempt is recorded here.
        </p>
      </div>
    </div>
  );
}
