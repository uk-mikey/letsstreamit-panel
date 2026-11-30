"use client";

import { useEffect, useState } from "react";
import { Alert, CopyButton, Field } from "@/components/ui";
import { HeadingIcon } from "@/components/heading-icon";
import { AUDIO_ENGINE_CHOICES } from "@/lib/engines";
// The same normaliser the API runs on save, so an imported file is clamped and
// defaulted exactly like one typed in by hand.
import { parsePackages } from "@/lib/provisioning-shared";

type Package = {
  code: string;
  name: string;
  maxListeners: number;
  bitrate: number;
  autodj: boolean;
  /** HD sound: pins the AutoDJ encode to 320 kbps / 48 kHz stereo. */
  hdAudio: boolean;
  /** Engine id the station is built on ("/stream" mount for Icecast). */
  engine: string;
  mount: string;
  /** AutoDJ disk allowance in MB; null = the panel's server-wide quota. */
  diskQuotaMb: number | null;
  /** How many stations (streams) an account on this plan may run. */
  maxStreams: number;
};

type Service = {
  id: string;
  panel: string;
  externalId: string;
  label: string;
  clientEmail: string;
  stationId: string | null;
  stationName: string | null;
  package: string;
  status: string;
  createdAt: string | null;
};

type Event = {
  id: number;
  panel: string;
  externalId: string;
  action: string;
  ok: boolean;
  message: string;
  createdAt: string | null;
};

type ModuleInfo = { panel: string; label: string; path: string; language: string; blurb: string };

type Status = {
  configured: boolean;
  enabled: boolean;
  envLocked: boolean;
  source: "env" | "setting" | "none";
  key: string;
  services: Service[];
  events: Event[];
  packages: Package[];
  modules: ModuleInfo[];
};

/**
 * Admin → Server settings → Provisioning.
 *
 * This is the screen a hosting company lives in while wiring LetsStreamIt into
 * WHMCS (or Blesta, HostBill, Upmind, ClientExec, FOSSBilling): the key to paste
 * there, the plans they are allowed to sell, which services are currently
 * managed, and what the billing panels have been asking for — refusals included,
 * because "WHMCS says it created the account but I see nothing" is answered by
 * the last few rows of the activity list.
 */
export function ProvisioningSettings() {
  const [status, setStatus] = useState<Status | null>(null);
  const [plans, setPlans] = useState<Package[]>([]);
  const [keyInput, setKeyInput] = useState("");
  const [reveal, setReveal] = useState(false);
  const [origin, setOrigin] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await fetch("/api/admin/provisioning", { cache: "no-store" });
        const data = await res.json();
        if (!alive) return;
        // Read after the first await: the endpoints shown below are this panel's
        // own origin, and a state write in the effect body would render twice.
        setOrigin(window.location.origin);
        if (!res.ok) setError(data.error || "Could not read the provisioning settings.");
        else {
          setStatus(data);
          setPlans(data.packages || []);
        }
      } catch {
        if (alive) setError("Network error.");
      }
      if (alive) setLoading(false);
    })();
    return () => {
      alive = false;
    };
  }, []);

  async function act(action: string, extra: Record<string, unknown> = {}) {
    setBusy(action);
    setError(null);
    setOk(null);
    try {
      const res = await fetch("/api/admin/provisioning", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...extra }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "That change did not go through.");
        return;
      }
      setStatus(data);
      setPlans(data.packages || []);
      if (action === "save-key") setKeyInput("");
      setOk(data.message || "Saved.");
    } catch {
      setError("Network error — the change may not have been saved.");
    }
    setBusy(null);
  }

  /**
   * Download the catalogue as JSON, so the same plans can be loaded on another
   * panel. The export carries the plans the screen is showing (not the last
   * saved copy) and is normalised first, so the file holds what the server will
   * actually store.
   */
  function downloadPlans() {
    if (!plans.length) return;
    const payload = {
      format: "letsstreamit.plans",
      version: 1,
      exportedAt: new Date().toISOString(),
      packages: parsePackages(plans),
    };
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" })
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = `letsstreamit-plans-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setError(null);
    setOk(`Downloaded ${payload.packages.length} plan${payload.packages.length === 1 ? "" : "s"} — import the file on the other panel.`);
  }

  /** Load a downloaded catalogue into the editor. Nothing is written until Save plans. */
  async function importPlans(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0] ?? null;
    // Clear the input so choosing the same file twice still fires a change.
    e.target.value = "";
    if (!file) return;
    setError(null);
    setOk(null);
    try {
      const raw = JSON.parse(await file.text()) as unknown;
      const list = Array.isArray(raw)
        ? raw
        : (raw as { packages?: unknown } | null)?.packages;
      if (!Array.isArray(list) || list.length === 0) {
        setError("That file has no plan list in it. Download one from the panel you are copying.");
        return;
      }
      const usable = list.some(
        (entry) =>
          !!entry &&
          typeof entry === "object" &&
          typeof (entry as { code?: unknown }).code === "string" &&
          (entry as { code: string }).code.trim() !== ""
      );
      if (!usable) {
        setError("No entry in that file has a plan code, so there is nothing to import.");
        return;
      }
      const parsed = parsePackages(list);
      setPlans(parsed);
      setOk(
        `Loaded ${parsed.length} plan${parsed.length === 1 ? "" : "s"} from ${file.name}. Check them, then press Save plans to apply.`
      );
    } catch {
      setError("That file is not a plans JSON export.");
    }
  }

  if (loading) {
    return (
      <div className="card p-6">
        <p className="text-sm text-muted">Reading the provisioning settings…</p>
      </div>
    );
  }

  const badge = !status?.configured
    ? { cls: "badge badge-stopped", text: "no key" }
    : status.enabled
      ? { cls: "badge badge-ok", text: "live" }
      : { cls: "badge badge-ember", text: "paused" };

  const endpoint = `${origin}/api/provisioning`;
  const upmindEndpoint = `${origin}/api/provisioning/upmind`;

  return (
    <div className="space-y-6">
      {error ? <Alert>{error}</Alert> : null}
      {ok ? <Alert kind="ok">{ok}</Alert> : null}

      {/* ------------------------------------------------------------ key */}
      <div className="card p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="🔑" />Provisioning key</h2>
            <p className="mt-1 text-sm text-muted">
              Every billing platform authenticates with this one key. Paste it into the module
              settings of each panel you sell from.
            </p>
          </div>
          <span className={badge.cls}>{badge.text}</span>
        </div>

        {status?.envLocked ? (
          <div className="mt-4">
            <Alert>
              The key in force comes from a <code>PROVISIONING_API_KEY</code> variable set in this
              server&apos;s own environment, so it cannot be shown or changed here. Unset it there (a
              systemd unit, a Docker environment or the shell that starts the panel) to manage the
              key from this screen.
            </Alert>
          </div>
        ) : (
          <div className="mt-4 space-y-4">
            {status?.key ? (
              <div className="rounded-xl border border-edge bg-raised p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <code className="min-w-0 flex-1 break-all font-mono text-xs">
                    {reveal ? status.key : `${status.key.slice(0, 12)}${"•".repeat(24)}`}
                  </code>
                  <button
                    type="button"
                    className="btn btn-ghost !px-3 !py-1 text-xs"
                    onClick={() => setReveal((v) => !v)}
                    aria-pressed={reveal}
                  >
                    {reveal ? "Hide" : "Reveal"}
                  </button>
                  <CopyButton value={status.key} label="Copy key" />
                </div>
              </div>
            ) : (
              <Alert>
                No key yet — the API refuses every request until you generate one.
              </Alert>
            )}

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy !== null}
                onClick={() => act("regenerate")}
              >
                {busy === "regenerate" ? "Generating…" : status?.key ? "Generate new key" : "Generate key"}
              </button>
              {status?.key ? (
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={busy !== null}
                  onClick={() => act("clear")}
                >
                  {busy === "clear" ? "Removing…" : "Remove key"}
                </button>
              ) : null}
              <button
                type="button"
                className="btn btn-ghost"
                disabled={busy !== null || !status?.configured}
                onClick={() => act(status?.enabled ? "disable" : "enable")}
              >
                {status?.enabled ? "Pause provisioning" : "Resume provisioning"}
              </button>
            </div>

            <details className="text-sm">
              <summary className="cursor-pointer font-semibold">
                Have a key from somewhere else? Paste it here.
              </summary>
              <div className="mt-3 flex flex-wrap items-end gap-2">
                <label className="min-w-0 flex-1">
                  <span className="mb-1 block text-sm font-semibold">Key</span>
                  <input
                    className="input font-mono text-xs"
                    value={keyInput}
                    onChange={(e) => setKeyInput(e.target.value)}
                    placeholder="lsi_prov_…"
                    spellCheck={false}
                  />
                </label>
                <button
                  type="button"
                  className="btn"
                  disabled={busy !== null || keyInput.trim().length < 12}
                  onClick={() => act("save-key", { key: keyInput })}
                >
                  Save key
                </button>
              </div>
            </details>
          </div>
        )}

        <dl className="mt-5 grid gap-2 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-xs font-semibold uppercase tracking-wide text-muted">Endpoint</dt>
            <dd className="break-all font-mono text-xs">{endpoint}</dd>
          </div>
          <div>
            <dt className="text-xs font-semibold uppercase tracking-wide text-muted">
              Upmind generic API
            </dt>
            <dd className="break-all font-mono text-xs">{upmindEndpoint}</dd>
          </div>
        </dl>
        <p className="mt-3 text-sm text-muted">
          Send <code className="font-mono text-xs">POST</code> with{" "}
          <code className="font-mono text-xs">Authorization: Bearer &lt;key&gt;</code> and a JSON body
          such as <code className="font-mono text-xs">{`{"action":"ping"}`}</code>. Actions: create,
          info, suspend, unsuspend, terminate, change, usage, sso.
        </p>
      </div>

      {/* --------------------------------------------------------- plans */}
      <div className="card p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="💳" />Plans the billing panels may sell</h2>
            <p className="mt-1 text-sm text-muted">
              A plan sets the listener slots, the AutoDJ bitrate, HD sound, the audio engine and mount
              point the station is built on, AutoDJ on/off, the AutoDJ disk space it may fill, and how
              many streams (stations) the account may run. Leave the disk field empty to follow the
              panel&apos;s server-wide media quota.             A video order is served by the station's video engine
            (MediaMTX, SRS, Red5 Free, Red5 Pro or NGINX RTMP); the plan's audio engine does not apply.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="btn btn-ghost !px-3 !py-1 text-xs cursor-pointer">
              Import plans
              <input
                type="file"
                accept=".json,application/json"
                className="sr-only"
                onChange={importPlans}
              />
            </label>
            <button
              type="button"
              className="btn btn-ghost !px-3 !py-1 text-xs"
              disabled={plans.length === 0}
              onClick={downloadPlans}
            >
              Download plans
            </button>
            <button
              type="button"
              className="btn btn-ghost !px-3 !py-1 text-xs"
              onClick={() =>
                setPlans((list) => [
                  ...list,
                  {
                    code: `plan-${list.length + 1}`,
                    name: `Plan ${list.length + 1}`,
                    maxListeners: 100,
                    bitrate: 128,
                    autodj: true,
                    hdAudio: false,
                    engine: "icecast",
                    mount: "/stream",
                    diskQuotaMb: null,
                    maxStreams: 1,
                  },
                ])
              }
            >
              Add plan
            </button>
          </div>
        </div>

        <div className="mt-4 space-y-2">
          {plans.map((plan, index) => (
            <div
              key={`${plan.code}-${index}`}
              className="rounded-xl border border-edge bg-raised p-3"
            >
              <div className="grid items-end gap-2 sm:grid-cols-[1.2fr_1.2fr_auto_auto_auto_auto_auto]">
              <label className="block">
                <span className="mb-1 block text-xs font-semibold">Code</span>
                <input
                  className="input font-mono text-xs"
                  value={plan.code}
                  onChange={(e) =>
                    setPlans((list) =>
                      list.map((p, i) => (i === index ? { ...p, code: e.target.value } : p))
                    )
                  }
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-semibold">Name</span>
                <input
                  className="input text-xs"
                  value={plan.name}
                  onChange={(e) =>
                    setPlans((list) =>
                      list.map((p, i) => (i === index ? { ...p, name: e.target.value } : p))
                    )
                  }
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-semibold">Listeners</span>
                <input
                  className="input !w-24 text-xs"
                  type="number"
                  min={1}
                  max={10000}
                  value={plan.maxListeners}
                  onChange={(e) =>
                    setPlans((list) =>
                      list.map((p, i) =>
                        i === index ? { ...p, maxListeners: Number(e.target.value) } : p
                      )
                    )
                  }
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-semibold">kbps</span>
                <input
                  className="input !w-20 text-xs"
                  type="number"
                  min={32}
                  max={320}
                  value={plan.bitrate}
                  onChange={(e) =>
                    setPlans((list) =>
                      list.map((p, i) => (i === index ? { ...p, bitrate: Number(e.target.value) } : p))
                    )
                  }
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-semibold">Disk MB</span>
                <input
                  className="input !w-24 text-xs"
                  type="number"
                  min={64}
                  max={1024 * 1024}
                  placeholder="server"
                  value={plan.diskQuotaMb ?? ""}
                  onChange={(e) => {
                    const raw = e.target.value.trim();
                    setPlans((list) =>
                      list.map((p, i) =>
                        i === index
                          ? { ...p, diskQuotaMb: raw === "" ? null : Number(raw) }
                          : p
                      )
                    );
                  }}
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-semibold">Streams</span>
                <input
                  className="input !w-20 text-xs"
                  type="number"
                  min={1}
                  max={100}
                  value={plan.maxStreams}
                  onChange={(e) =>
                    setPlans((list) =>
                      list.map((p, i) =>
                        i === index ? { ...p, maxStreams: Number(e.target.value) } : p
                      )
                    )
                  }
                />
              </label>
              <button
                type="button"
                className="btn btn-ghost !px-3 !py-1 text-xs"
                onClick={() => setPlans((list) => list.filter((_, i) => i !== index))}
                aria-label={`Remove ${plan.name}`}
              >
                Remove
              </button>
              </div>

              <div className="mt-2 grid items-end gap-2 sm:grid-cols-[1fr_1fr_auto_auto]">
                <label className="block">
                  <span className="mb-1 block text-xs font-semibold">Engine</span>
                  <select
                    className="input text-xs"
                    value={plan.engine}
                    onChange={(e) =>
                      setPlans((list) =>
                        list.map((p, i) => (i === index ? { ...p, engine: e.target.value } : p))
                      )
                    }
                  >
                    {AUDIO_ENGINE_CHOICES.map((choice) => (
                      <option key={choice.value} value={choice.value}>
                        {choice.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block">
                  <span className="mb-1 block text-xs font-semibold">Mount point</span>
                  <input
                    className="input font-mono text-xs"
                    value={plan.mount}
                    placeholder="/stream"
                    spellCheck={false}
                    onChange={(e) =>
                      setPlans((list) =>
                        list.map((p, i) => (i === index ? { ...p, mount: e.target.value } : p))
                      )
                    }
                  />
                </label>
                <label className="flex items-center gap-2 pb-2 text-xs font-semibold">
                  <input
                    type="checkbox"
                    checked={plan.hdAudio}
                    onChange={(e) =>
                      setPlans((list) =>
                        list.map((p, i) => (i === index ? { ...p, hdAudio: e.target.checked } : p))
                      )
                    }
                  />
                  HD sound
                </label>
                <label className="flex items-center gap-2 pb-2 text-xs font-semibold">
                  <input
                    type="checkbox"
                    checked={plan.autodj}
                    onChange={(e) =>
                      setPlans((list) =>
                        list.map((p, i) => (i === index ? { ...p, autodj: e.target.checked } : p))
                      )
                    }
                  />
                  AutoDJ
                </label>
              </div>

              {plan.hdAudio ? (
                <p className="mt-2 text-xs text-muted">
                  HD sound pins the encode to 320 kbps / 48 kHz stereo, so the kbps field is ignored
                  while it is on.
                </p>
              ) : null}
            </div>
          ))}
        </div>

        <div className="mt-4">
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy !== null || plans.length === 0}
            onClick={() => act("save-packages", { packages: plans })}
          >
            {busy === "save-packages" ? "Saving…" : "Save plans"}
          </button>
          <p className="mt-2 text-xs text-muted">
            Download plans writes the catalogue to a JSON file; Import plans loads one from another
            panel into this list, and nothing is applied until you press Save plans.
          </p>
        </div>
      </div>

      {/* ------------------------------------------------------- modules */}
      <div className="card p-6">
        <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="🧩" />Billing platform modules</h2>
        <p className="mt-1 text-sm text-muted">
          These ship inside the panel source at <code className="font-mono text-xs">billing/</code>{" "}
          (so they also arrive with{" "}
          <code className="font-mono text-xs">curl …/install.sh | sh</code>). Copy the folder into
          your billing platform and set the endpoint above plus the key.
        </p>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs uppercase tracking-wide text-muted">
                <th className="py-2 pr-3">Platform</th>
                <th className="py-2 pr-3">Module path in the panel source</th>
                <th className="py-2">Notes</th>
              </tr>
            </thead>
            <tbody>
              {(status?.modules || []).map((m) => (
                <tr key={m.panel} className="border-t border-edge align-top">
                  <td className="py-2 pr-3 font-semibold whitespace-nowrap">
                    {m.label}
                    <span className="block text-xs font-normal text-muted">{m.language}</span>
                  </td>
                  <td className="py-2 pr-3 font-mono text-xs break-all">{m.path}</td>
                  <td className="py-2 text-muted">{m.blurb}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* ------------------------------------------------------ services */}
      <div className="card p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="🛠️" />Services managed by billing panels</h2>
          <span className="text-xs text-muted">{status?.services.length ?? 0} recent</span>
        </div>
        {!status?.services.length ? (
          <p className="mt-3 text-sm text-muted">
            Nothing yet. The first order your billing panel provisions shows up here.
          </p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs uppercase tracking-wide text-muted">
                  <th className="py-2 pr-3">Panel</th>
                  <th className="py-2 pr-3">External id</th>
                  <th className="py-2 pr-3">Station</th>
                  <th className="py-2 pr-3">Client</th>
                  <th className="py-2 pr-3">Plan</th>
                  <th className="py-2">Status</th>
                </tr>
              </thead>
              <tbody>
                {status.services.map((s) => (
                  <tr key={s.id} className="border-t border-edge">
                    <td className="py-2 pr-3 font-semibold">{s.panel}</td>
                    <td className="py-2 pr-3 font-mono text-xs">{s.externalId}</td>
                    <td className="py-2 pr-3">{s.stationName || s.label || "—"}</td>
                    <td className="py-2 pr-3 text-muted">{s.clientEmail}</td>
                    <td className="py-2 pr-3 font-mono text-xs">{s.package}</td>
                    <td className="py-2">
                      <span
                        className={
                          s.status === "active"
                            ? "badge badge-ok"
                            : s.status === "suspended"
                              ? "badge badge-ember"
                              : "badge badge-stopped"
                        }
                      >
                        {s.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* ------------------------------------------------------- activity */}
      <div className="card p-6">
        <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="📋" />Recent provisioning activity</h2>
        <p className="mt-1 text-sm text-muted">
          Every call a billing panel made, newest first — including the ones that were refused.
        </p>
        {!status?.events.length ? (
          <p className="mt-3 text-sm text-muted">No calls yet.</p>
        ) : (
          <ul className="mt-4 space-y-2 text-sm">
            {status.events.map((e) => (
              <li key={e.id} className="flex flex-wrap items-baseline gap-2 border-t border-edge pt-2">
                <span className={e.ok ? "badge badge-ok" : "badge badge-stopped"}>
                  {e.action}
                </span>
                <span className="font-mono text-xs text-muted">
                  {e.panel}/{e.externalId || "—"}
                </span>
                <span className="min-w-0 flex-1 break-words">{e.message}</span>
                <span className="text-xs text-muted">
                  {e.createdAt ? new Date(e.createdAt).toLocaleString() : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* ---------------------------------------------------------- reset */}
      <div className="card p-6">
        <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="♻️" />Reset</h2>
        <p className="mt-1 text-sm text-muted">
          Clears the key, the on/off switch and the plan catalogue. Services already provisioned —
          and their stations — are left alone.
        </p>
        <div className="mt-4">
          <button
            type="button"
            className="btn btn-ghost"
            disabled={busy !== null}
            onClick={() => act("reset")}
          >
            {busy === "reset" ? "Clearing…" : "Clear provisioning settings"}
          </button>
        </div>
        <div className="mt-4">
          <Field label="Test it from a shell">
            <pre className="overflow-x-auto rounded-xl border border-edge bg-raised p-3 text-xs">
              {`curl -s ${endpoint} -H "Authorization: Bearer <key>" \\\n  -H "content-type: application/json" \\\n  -d '{"action":"ping"}'`}
            </pre>
          </Field>
        </div>
      </div>
    </div>
  );
}
