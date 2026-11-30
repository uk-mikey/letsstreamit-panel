"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Alert } from "@/components/ui";
import { HeadingIcon } from "@/components/heading-icon";
import { ProvisioningSettings } from "@/components/provisioning-settings";

type IntegrationRow = {
  id: string;
  n: number;
  name: string;
  category: string;
  configured: boolean;
  missing: string[];
  requiredKeys: string[];
  envKeys: string[];
  summary: string;
  hook: string;
  docsUrl: string;
  panelManaged?: { href: string; label: string };
};

/** One credential the panel can hold (names and state only — never a secret). */
type KeyRow = {
  env: string;
  integration: string;
  label: string;
  secret: boolean;
  hint: string;
  example: string;
  serverOnly: boolean;
  source: "server" | "panel" | "none";
  set: boolean;
  value: string;
};

type BillingModule = {
  slug: string;
  label: string;
  target: string;
  note: string;
  download: boolean;
  files: number;
  bytes: number;
};

type Payload = {
  integrations: IntegrationRow[];
  keys: KeyRow[];
  store: { file: string };
  billing: { modules: BillingModule[] };
  database: { managed: boolean; host: string; database: string; passwordProtected: boolean };
  heartbeat: {
    configured: boolean;
    monitor: string;
    ticks: number;
    pings: number;
    lastPingAgoMs: number | null;
    stale: boolean;
    lastError: string | null;
  };
  video: { configured: boolean };
  search: { configured: boolean; health: { ok: boolean; version?: string; error?: string } };
  uptime: {
    configured: boolean;
    account: { monitorLimit?: number; monitorsUsed?: number };
    monitors: { id: number; name: string; url: string; status: number; uptime: string | null }[];
    error?: string;
  };
  support: { configured: boolean; open: { ok: boolean; count: number } };
  analytics: { configured: boolean };
  newsletter: { provider: string | null; subscribers: number; recent: { email: string; at: string }[] };
  voice: { provider: string | null; providers: { provider: string; configured: boolean }[]; normalization: boolean };
  callin: { provider: string | null; number: string | null; recent: { id: string; note: string; requestedBy: string }[] };
  merch: { provider: string | null; shopUrl: string | null };
  enrichment: { configured: boolean };
  archive: { configured: boolean; summary: { uploaded: number; pending: number; failed: number } };
  abuse: { configured: boolean; flags: number; recent: { id: number; kind: string; reason: string; createdAt: string }[] };
  recognition: {
    configured: boolean;
    provider: "soundhound" | "shazam" | "audd" | null;
    providers: ("soundhound" | "shazam" | "audd")[];
  };
};

/** Actions offered per integration id (POST /api/admin/integrations). */
const ACTIONS: Record<string, { label: string; action: string }[]> = {
  uptime: [{ label: "Sync monitors", action: "sync-monitors" }],
  heartbeat: [{ label: "Send test ping", action: "test-heartbeat" }],
  search: [
    { label: "Rebuild index", action: "reindex" },
    { label: "Test connection", action: "test-search" },
  ],
  video: [{ label: "Publish newest recording", action: "publish-mux" }],
  archive: [{ label: "Archive now", action: "archive-now" }],
  recognition: [{ label: "Identify a live station", action: "test-recognition" }],
};

/** Provider ids as operators know the services. */
function recognitionName(provider: "soundhound" | "shazam" | "audd" | null): string {
  if (provider === "soundhound") return "SoundHound";
  if (provider === "audd") return "AudD";
  return "Shazam";
}

function ago(ms: number | null): string {
  if (ms === null) return "never";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s ago`;
  return `${Math.round(s / 60)}m ago`;
}

function fmtSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}

/** Where a value in force comes from, in one word. */
function sourceLabel(k: KeyRow): string {
  if (k.source === "server") return "server environment";
  if (k.source === "panel") return "saved on this server";
  return "not set";
}

export function IntegrationsPanel() {
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  /** Field values the operator has typed but not saved yet, by variable name. */
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [query, setQuery] = useState("");

  /** Fetch without touching state, so both the effect and Refresh can use it. */
  const fetchPayload = useCallback(async (): Promise<{ data?: Payload; error?: string }> => {
    try {
      const res = await fetch("/api/admin/integrations", { cache: "no-store" });
      const body = (await res.json()) as Payload & { error?: string };
      if (!res.ok) return { error: body.error || "Could not load integrations." };
      return { data: body };
    } catch {
      return { error: "Network error." };
    }
  }, []);

  const load = useCallback(async () => {
    const result = await fetchPayload();
    if (result.error) setError(result.error);
    else {
      setError(null);
      setData(result.data ?? null);
    }
  }, [fetchPayload]);

  useEffect(() => {
    let alive = true;
    async function boot() {
      const result = await fetchPayload();
      if (!alive) return;
      if (result.error) setError(result.error);
      else {
        setError(null);
        setData(result.data ?? null);
      }
    }
    boot();
    return () => {
      alive = false;
    };
  }, [fetchPayload]);

  async function post(payload: Record<string, unknown>, label: string): Promise<boolean> {
    setBusy(label);
    setResult(null);
    setError(null);
    try {
      const res = await fetch("/api/admin/integrations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = (await res.json()) as Record<string, unknown> & { error?: string; message?: string };
      const ok = res.ok;
      setResult({
        ok,
        text: ok
          ? (body.message as string) || `${label}: ${JSON.stringify(body)}`
          : body.error || `${label} failed (HTTP ${res.status}).`,
      });
      await load();
      return ok;
    } catch {
      setResult({ ok: false, text: `${label} failed: network error.` });
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function run(action: string, label: string) {
    await post({ action }, label);
  }

  /** Save every field the operator typed (an empty field is simply not sent). */
  async function saveKeys(integrationId: string, names: string[]) {
    const values: Record<string, string> = {};
    for (const name of names) {
      const typed = (drafts[name] ?? "").trim();
      if (typed !== "") values[name] = typed;
    }
    if (Object.keys(values).length === 0) {
      setResult({ ok: false, text: "Type a value first — an empty field is left as it is." });
      return;
    }
    const ok = await post({ action: "save-keys", values }, `Save ${integrationId}`);
    if (ok) {
      setDrafts((prev) => {
        const next = { ...prev };
        for (const name of Object.keys(values)) delete next[name];
        return next;
      });
    }
  }

  async function clearKeys(names: string[], label: string) {
    await post({ action: "clear-keys", keys: names }, label);
  }

  const keysByIntegration = useMemo(() => {
    const map = new Map<string, KeyRow[]>();
    for (const k of data?.keys ?? []) {
      const list = map.get(k.integration) ?? [];
      list.push(k);
      map.set(k.integration, list);
    }
    return map;
  }, [data]);

  if (error) return <Alert>{error}</Alert>;
  if (!data) return <p className="text-sm text-muted">Loading integrations…</p>;

  const q = query.trim().toLowerCase();
  const shown = data.integrations.filter((i) => {
    if (!q) return true;
    const keyNames = (keysByIntegration.get(i.id) ?? []).map((k) => `${k.env} ${k.label}`).join(" ");
    return `${i.name} ${i.category} ${i.summary} ${keyNames}`.toLowerCase().includes(q);
  });
  const live = data.integrations.filter((i) =>
    i.id === "recognition" ? data.recognition.configured : i.configured
  ).length;

  return (
    <div className="space-y-6">
      <div className="card min-w-0 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-bold">
              <HeadingIcon icon="🧩" />
              {live} of {data.integrations.length} integrations live
            </h2>
            <p className="mt-1 text-sm text-muted">
              {live === 0
                ? "Nothing configured yet — the panel is running entirely on its own engines and database."
                : "Nothing here is required: an integration is a choice, and the panel keeps its built-in behaviour without one."}
            </p>
          </div>
          <div className="flex gap-2">
            <input
              className="input !py-1.5 !text-sm w-48 sm:w-64"
              placeholder="Search integrations…"
              value={query}
              aria-label="Search integrations"
              onChange={(e) => setQuery(e.target.value)}
            />
            <button className="btn btn-ghost !py-1.5 !text-sm" onClick={() => void load()} disabled={busy !== null}>
              Refresh
            </button>
          </div>
        </div>
        <p className="mt-3 text-xs text-muted">
          Credentials are stored <strong>on this server</strong>, in{" "}
          <code className="code break-all">{data.store.file}</code> — written here, read by every panel process on demand,
          never sent to the browser and never held by a hosting dashboard. A variable already present in the
          server&apos;s own environment (systemd, Docker, a secret manager) always wins over the saved value, and every
          field below says which of the two is in force.
        </p>
        {result ? (
          <div className="mt-3">
            <Alert kind={result.ok ? "ok" : "error"}>{result.text}</Alert>
          </div>
        ) : null}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        {shown.map((i) => {
          const keys = (keysByIntegration.get(i.id) ?? []).filter((k) => !k.serverOnly);
          const serverOnly = (keysByIntegration.get(i.id) ?? []).filter((k) => k.serverOnly);
          // The recognition card's saved keys live in the settings table, so the
          // live answer decides rather than the environment-only fallback.
          const live = i.id === "recognition" ? data.recognition.configured : i.configured;
          return (
            <div key={i.id} className="card flex min-w-0 flex-col gap-3 p-5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="badge badge-ember !normal-case">#{i.n}</span>
                    <span className="truncate font-bold">{i.name}</span>
                  </div>
                  <div className="mt-1 text-[11px] uppercase tracking-wider text-muted">{i.category}</div>
                </div>
                <span className={`badge ${live ? "badge-ok" : "badge-stopped"}`}>
                  {live ? "live" : "not configured"}
                </span>
              </div>

              <p className="text-sm text-muted">{i.summary}</p>
              <p className="text-xs text-muted">{i.hook}</p>

              {i.panelManaged ? (
                <p className="text-xs text-muted">
                  Configured in{" "}
                  <a className="underline" href={i.panelManaged.href}>
                    {i.panelManaged.label}
                  </a>
                  .
                </p>
              ) : null}

              {serverOnly.length > 0 ? (
                <p className="text-xs text-muted">
                  {serverOnly.map((k) => (
                    <span key={k.env}>
                      <code className="code">{k.env}</code> is a server setting rather than a panel field — the panel
                      reads it before it can store anything. {k.hint}
                    </span>
                  ))}
                </p>
              ) : null}

              {keys.length > 0 ? (
                <div className="space-y-2 rounded-lg border border-edge bg-raised p-3">
                  {keys.map((k) => (
                    <label key={k.env} className="block">
                      <span className="flex flex-wrap items-center gap-2 text-xs font-semibold">
                        {k.label}
                        <span className="text-[10px] font-normal uppercase tracking-wide text-muted">
                          {sourceLabel(k)}
                        </span>
                      </span>
                      <div className="mt-1 flex gap-2">
                        <input
                          className="input !py-1.5 !text-sm"
                          type={k.secret ? "password" : "text"}
                          name={k.env}
                          autoComplete="off"
                          spellCheck={false}
                          aria-label={`${k.label} (${k.env})`}
                          placeholder={
                            k.set && k.secret
                              ? "•••••••• saved — type to replace"
                              : k.example || (k.set ? "saved" : "not set")
                          }
                          value={drafts[k.env] ?? (k.secret ? "" : k.value)}
                          onChange={(e) => setDrafts((prev) => ({ ...prev, [k.env]: e.target.value }))}
                        />
                        {k.source === "panel" ? (
                          <button
                            type="button"
                            className="btn btn-ghost !px-3 !py-1 !text-xs"
                            disabled={busy !== null}
                            onClick={() => void clearKeys([k.env], `Remove ${k.env}`)}
                          >
                            Remove
                          </button>
                        ) : null}
                      </div>
                      <span className="mt-1 block text-[11px] text-muted">{k.hint}</span>
                    </label>
                  ))}
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      className="btn btn-primary !py-1.5 !text-xs"
                      disabled={busy !== null || keys.every((k) => (drafts[k.env] ?? "").trim() === "")}
                      onClick={() => void saveKeys(i.id, keys.map((k) => k.env))}
                    >
                      {busy === `Save ${i.id}` ? "Saving…" : "Save credentials"}
                    </button>
                    {keys.some((k) => k.source === "panel") ? (
                      <button
                        type="button"
                        className="btn btn-ghost !py-1.5 !text-xs"
                        disabled={busy !== null}
                        onClick={() =>
                          void clearKeys(
                            keys.filter((k) => k.source === "panel").map((k) => k.env),
                            `Clear ${i.id}`
                          )
                        }
                      >
                        Remove saved values
                      </button>
                    ) : null}
                    <a className="text-xs text-muted underline" href={i.docsUrl} target="_blank" rel="noreferrer">
                      Provider docs
                    </a>
                  </div>
                </div>
              ) : null}

              {i.missing.length > 0 && !i.panelManaged ? (
                <p className="text-xs text-muted">
                  Still needed for this to switch on:{" "}
                  {i.missing.map((k, idx) => (
                    <span key={k}>
                      {idx > 0 ? ", " : ""}
                      <code className="code">{k}</code>
                    </span>
                  ))}
                </p>
              ) : null}

              {ACTIONS[i.id]?.length ? (
                <div className="mt-auto flex flex-wrap gap-2">
                  {ACTIONS[i.id].map((a) => (
                    <button
                      key={a.action}
                      className="btn btn-ghost !py-1.5 !text-xs"
                      disabled={busy !== null}
                      onClick={() => void run(a.action, a.label)}
                    >
                      {busy === a.action ? "Working…" : a.label}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>

      {/* --------------------------------------------------------- live detail */}
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="card min-w-0 p-5">
          <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="🗄️" />Control-plane database</h2>
          <p className="mt-2 text-sm text-muted">
            Host <code className="code">{data.database.host}</code> · database{" "}
            <code className="code">{data.database.database}</code>
            {data.database.passwordProtected ? " · password set" : " · no password"}
          </p>
          <p className="mt-2 text-xs text-muted">
            {data.database.managed
              ? "A DATABASE_URL is set on the server — this is a managed or external database."
              : "Using the built-in local Postgres. A managed server is a DATABASE_URL away, and that one value has to live in the server's own environment."}
          </p>
        </div>

        <div className="card min-w-0 p-5">
          <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="💓" />Scheduler heartbeat</h2>
          <p className="mt-2 text-sm text-muted">
            Last tick {ago(data.heartbeat.lastPingAgoMs)} · {data.heartbeat.ticks} ticks · {data.heartbeat.pings} pings
            {data.heartbeat.configured ? ` · monitor “${data.heartbeat.monitor}”` : " · not configured"}
          </p>
          {data.heartbeat.stale ? (
            <div className="mt-3">
              <Alert>
                The scheduler has not ticked recently — engines are not being reconciled and listener stats are not
                being collected.
              </Alert>
            </div>
          ) : null}
          {data.heartbeat.lastError ? (
            <p className="mt-2 text-xs text-[#ff8a80]">last failure: {data.heartbeat.lastError}</p>
          ) : null}
        </div>

        <div className="card min-w-0 p-5">
          <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="🔍" />Search index</h2>
          <p className="mt-2 text-sm text-muted">
            {data.search.configured
              ? data.search.health.ok
                ? `Meilisearch ${data.search.health.version ?? ""} reachable`
                : data.search.health.error
              : "Not configured — directory and library search use Postgres"}
          </p>
          {data.voice.providers.length > 0 ? (
            <p className="mt-2 text-xs text-muted">
              Voice providers:{" "}
              {data.voice.providers.map((v) => `${v.provider}${v.configured ? " ✓" : " ✗"}`).join(" · ")}
              {data.voice.normalization ? " · upload normalisation on" : ""}
            </p>
          ) : null}
        </div>

        <div className="card min-w-0 p-5">
          <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="🎧" />Song recognition</h2>
          <p className="mt-2 text-sm text-muted">
            {data.recognition.configured
              ? `Live via ${recognitionName(data.recognition.provider)} — every station page can identify the on-air track from the audio itself, cached for a minute per station.`
              : "Not configured — station pages show no Identify button. Save a SoundHound, Shazam or AudD key in Server settings → Music data & lyrics."}
          </p>
          {data.recognition.providers.length > 1 ? (
            <p className="mt-1 text-xs text-muted">
              Also available:{" "}
              {data.recognition.providers
                .filter((p) => p !== data.recognition.provider)
                .map((p) => recognitionName(p))
                .join(" · ")}
              {" "}— the preference is set in Server settings → Music data & lyrics.
            </p>
          ) : null}
        </div>

        <div className="card min-w-0 p-5">
          <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="📈" />Uptime monitors</h2>
          {!data.uptime.configured ? (
            <p className="mt-2 text-sm text-muted">Not configured.</p>
          ) : data.uptime.error ? (
            <p className="mt-2 text-sm text-[#ff8a80]">{data.uptime.error}</p>
          ) : (
            <>
              <p className="mt-2 text-xs text-muted">
                {data.uptime.monitors.length} monitor{data.uptime.monitors.length === 1 ? "" : "s"}
                {data.uptime.account.monitorLimit ? ` of ${data.uptime.account.monitorLimit} allowed` : ""}
              </p>
              <ul className="mt-2 space-y-1 text-sm">
                {data.uptime.monitors.slice(0, 8).map((m) => (
                  <li key={m.id} className="flex items-center justify-between gap-2">
                    <span className="truncate">{m.name}</span>
                    <span
                      className={`badge ${
                        m.status === 2 ? "badge-ok" : m.status === 8 || m.status === 9 ? "badge-error" : "badge-stopped"
                      }`}
                    >
                      {m.status === 2 ? "up" : m.status === 8 || m.status === 9 ? "down" : "paused"}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>

        <div className="card min-w-0 p-5">
          <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="✉️" />Newsletter &amp; merch</h2>
          <p className="mt-2 text-sm text-muted">
            Newsletter: {data.newsletter.provider ?? "not configured"} · {data.newsletter.subscribers} subscriber
            {data.newsletter.subscribers === 1 ? "" : "s"}
          </p>
          <p className="mt-1 text-sm text-muted">
            Store: {data.merch.provider ?? "not configured"}
            {data.merch.shopUrl ? ` · ${data.merch.shopUrl}` : ""}
          </p>
          <p className="mt-1 text-sm text-muted">
            Support inbox: {data.support.configured ? `live${data.support.open.ok ? ` · ${data.support.open.count} open` : ""}` : "not configured"}
            {data.callin.provider ? ` · call-in via ${data.callin.provider}${data.callin.number ? ` (${data.callin.number})` : ""}` : ""}
          </p>
        </div>

        <div className="card min-w-0 p-5">
          <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="🛡️" />Archive &amp; abuse protection</h2>
          <p className="mt-2 text-sm text-muted">
            Offsite archive: {data.archive.summary.uploaded} uploaded · {data.archive.summary.pending} pending ·{" "}
            {data.archive.summary.failed} failed
          </p>
          <p className="mt-1 text-sm text-muted">
            Abuse protection: {data.abuse.configured ? "Fingerprint live" : "IP + user-agent hashing"} ·{" "}
            {data.abuse.flags} action{data.abuse.flags === 1 ? "" : "s"} counted in the last 24 hours (sign-ins,
            sign-ups, resets and mail alongside requests and support messages)
          </p>
          {data.abuse.recent.length > 0 ? (
            <ul className="mt-2 space-y-1 text-xs text-muted">
              {data.abuse.recent.slice(0, 5).map((f) => (
                <li key={f.id} className="truncate">
                  {f.kind} · {f.reason || "counted"} · {new Date(f.createdAt).toLocaleString()}
                </li>
              ))}
            </ul>
          ) : null}
          {data.callin.recent.length > 0 ? (
            <ul className="mt-2 space-y-1 text-xs text-muted">
              {data.callin.recent.slice(0, 3).map((c) => (
                <li key={c.id} className="truncate">
                  {c.requestedBy}: {c.note}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </div>

      {/* ------------------------------------------------------- billing panels */}
      <div className="space-y-4" id="billing">
        <div>
          <h2 className="flex items-center gap-2 text-xl font-bold tracking-tight"><HeadingIcon icon="💳" className="text-xl" />Billing panels</h2>
          <p className="mt-1 max-w-3xl text-sm text-muted">
            Sell hosting through WHMCS, Blesta, HostBill, ClientExec, FOSSBilling or Upmind. Download the module for
            the platform you sell from, upload it into that platform, and point it at this panel with the key below —
            one key, one endpoint (<code className="code">/api/provisioning</code>), nine actions.
          </p>
        </div>

        <div className="card overflow-x-auto p-6">
          <table className="data w-full">
            <thead>
              <tr>
                <th>Platform</th>
                <th>Extract to</th>
                <th>Contents</th>
                <th className="text-right">Download</th>
              </tr>
            </thead>
            <tbody>
              {data.billing.modules.map((m) => (
                <tr key={m.slug}>
                  <td>
                    <div className="font-medium">{m.label}</div>
                    <div className="max-w-sm text-xs text-muted">{m.note}</div>
                  </td>
                  <td className="font-mono text-xs">{m.target || "—"}</td>
                  <td className="text-muted">
                    {m.download ? `${m.files} file${m.files === 1 ? "" : "s"} · ${fmtSize(m.bytes)}` : "no code"}
                  </td>
                  <td className="text-right">
                    {m.download ? (
                      <a className="btn btn-primary !py-1 !px-3 !text-xs" href={`/api/admin/billing?slug=${m.slug}`}>
                        Download .tar.gz
                      </a>
                    ) : (
                      <span className="text-xs text-muted">Point it at /api/provisioning/upmind</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-4 text-xs text-muted">
            Each archive keeps the module&apos;s own path, so
            <span className="font-mono"> tar xzf letsstreamit-whmcs-module.tar.gz -C /path/to/whmcs </span>
            puts the files exactly where that platform expects them. The modules here are the same ones in the panel
            source under <span className="font-mono">billing/</span>.
          </p>
        </div>

        <ProvisioningSettings />
      </div>
    </div>
  );
}
