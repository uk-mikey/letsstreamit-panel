"use client";

import { useState } from "react";
import { Alert } from "@/components/ui";
import { HeadingIcon } from "@/components/heading-icon";

type Settings = {
  digestEnabled: boolean;
  digestDay: number;
  digestHour: number;
  digestLastSentAt: string | null;
  aiSummary: boolean;
  rightsEnabled: boolean;
  rightsLastSentAt: string | null;
};

const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

// Fixed UTC text, not toLocaleString(): the server and the browser can be in
// different time zones, and a mismatch breaks hydration.
function when(iso: string | null): string {
  if (!iso) return "never";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "never" : `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/**
 * Scheduled station email (src/lib/digest.ts): the weekly listener digest and the
 * monthly rights report.
 *
 * The preview is the real email — built by the same function the sender calls —
 * except the optional AI intro, which is written at send time so opening this
 * page does not spend tokens. Tests always go to the owner's own address, never
 * to one typed here.
 */
export function DigestCard({
  stationId,
  initialSettings,
  audience,
  preview,
  mail,
}: {
  stationId: string;
  initialSettings: Settings;
  audience: number;
  preview: { subject: string; text: string } | null;
  mail: { mode: string; from: string };
}) {
  const [settings, setSettings] = useState<Settings>(initialSettings);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [showPreview, setShowPreview] = useState(false);

  async function post(action: string, patch: Record<string, unknown> = {}) {
    setError("");
    setStatus("");
    setBusy(true);
    try {
      const res = await fetch(`/api/stations/${stationId}/digest`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...patch }),
      });
      const data = (await res.json()) as { error?: string; settings?: Settings; sent?: number; mode?: string; plays?: number };
      if (!res.ok) {
        setError(data.error || "That did not work.");
        return null;
      }
      if (data.settings) setSettings(data.settings);
      return data;
    } catch {
      setError("The panel could not be reached.");
      return null;
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card p-6">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-2 font-bold">
            <HeadingIcon icon="📬" />
            Weekly digest &amp; rights report
          </h2>
          <p className="mt-1 max-w-2xl text-sm text-muted">
            One email a week to your newsletter subscribers: this week&rsquo;s shows, the newest
            episodes and the most-played tracks. The rights report goes to you monthly with the
            play log and ISRCs. Mail is {mail.mode === "smtp" ? "live" : "not configured, so messages are logged only"}.
          </p>
        </div>
        <span className="text-xs uppercase tracking-widest text-muted">{audience} subscribers</span>
      </div>

      {error ? (
        <div className="mt-4">
          <Alert>{error}</Alert>
        </div>
      ) : null}
      {status ? (
        <div className="mt-4 rounded-lg border border-ember/40 bg-ember/5 px-3 py-2 text-sm">{status}</div>
      ) : null}

      <div className="mt-5 grid gap-4 sm:grid-cols-2">
        <div className="rounded-lg border border-edge p-4">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={settings.digestEnabled}
              onChange={(e) => setSettings({ ...settings, digestEnabled: e.target.checked })}
            />
            <span className="text-sm font-semibold">Send the weekly digest</span>
          </label>
          <label className="mt-3 flex items-start gap-2">
            <input
              type="checkbox"
              className="mt-1"
              checked={settings.aiSummary}
              onChange={(e) => setSettings({ ...settings, aiSummary: e.target.checked })}
            />
            <span>
              <span className="text-sm">Add an AI-written intro</span>
              <span className="block text-xs text-muted">
                Two sentences from your own AI key, added when the email is sent. The preview
                below does not include it.
              </span>
            </span>
          </label>
          <div className="mt-3 grid grid-cols-2 gap-3">
            <label>
              <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-muted">Day</span>
              <select
                className="input"
                value={settings.digestDay}
                onChange={(e) => setSettings({ ...settings, digestDay: Number(e.target.value) })}
              >
                {DAYS.map((day, i) => (
                  <option key={day} value={i}>
                    {day}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-muted">Hour (UTC)</span>
              <input
                className="input"
                type="number"
                min={0}
                max={23}
                value={settings.digestHour}
                onChange={(e) => setSettings({ ...settings, digestHour: Number(e.target.value) })}
              />
            </label>
          </div>
          <p className="mt-2 text-xs text-muted">Last sent: {when(settings.digestLastSentAt)}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              className="btn btn-primary !py-1.5 !text-xs"
              type="button"
              disabled={busy}
              onClick={async () => {
                const saved = await post("save", {
                  digestEnabled: settings.digestEnabled,
                  digestDay: settings.digestDay,
                  digestHour: settings.digestHour,
                  aiSummary: settings.aiSummary,
                  rightsEnabled: settings.rightsEnabled,
                });
                if (saved) setStatus("Saved.");
              }}
            >
              Save
            </button>
            <button
              className="btn btn-ghost !py-1.5 !text-xs"
              type="button"
              disabled={busy}
              onClick={async () => {
                const result = await post("send-test");
                if (result) setStatus(`Test sent to you (${result.mode}).`);
              }}
            >
              Send test to me
            </button>
            <button
              className="btn btn-ghost !py-1.5 !text-xs"
              type="button"
              disabled={busy}
              onClick={async () => {
                const result = await post("send-now");
                if (result) setStatus(`Sent to ${result.sent} subscriber(s).`);
              }}
            >
              Send now
            </button>
          </div>
        </div>

        <div className="rounded-lg border border-edge p-4">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={settings.rightsEnabled}
              onChange={(e) => setSettings({ ...settings, rightsEnabled: e.target.checked })}
            />
            <span className="text-sm font-semibold">Email me the monthly rights report</span>
          </label>
          <p className="mt-2 text-xs text-muted">
            On the 1st, covering the previous month: every title aired, its plays and its ISRC.
            Last sent: {when(settings.rightsLastSentAt)}.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              className="btn btn-ghost !py-1.5 !text-xs"
              type="button"
              disabled={busy}
              onClick={async () => {
                const result = await post("rights-test");
                if (result) setStatus(`Rights report sent to you (${result.plays} plays).`);
              }}
            >
              Send this month to me
            </button>
            <a
              className="btn btn-ghost !py-1.5 !text-xs"
              href={`/api/stations/${stationId}/reports?kind=rights&format=csv`}
            >
              Download CSV
            </a>
          </div>
        </div>
      </div>

      <div className="mt-4">
        <button className="btn btn-ghost !py-1.5 !text-xs" type="button" onClick={() => setShowPreview(!showPreview)}>
          {showPreview ? "Hide preview" : "Preview the email"}
        </button>
        {showPreview ? (
          preview ? (
            <div className="mt-3 rounded-lg border border-edge bg-raised p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted">Subject</p>
              <p className="text-sm font-semibold">{preview.subject}</p>
              <pre className="mt-3 max-h-80 overflow-auto whitespace-pre-wrap font-mono text-xs leading-relaxed">
                {preview.text}
              </pre>
            </div>
          ) : (
            <p className="mt-2 text-sm text-muted">Nothing to preview yet.</p>
          )
        ) : null}
      </div>
    </div>
  );
}
