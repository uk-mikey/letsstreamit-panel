"use client";

import { useCallback, useEffect, useState } from "react";
import { HeadingIcon } from "@/components/heading-icon";

type DebugData = {
  ok: boolean;
  now: string;
  snapshotMs: number;
  runtime: {
    app: string;
    version: string;
    node: string;
    platform: string;
    pid: number;
    uptimeSec: number;
    memoryMb: { rss: number; heapUsed: number; heapTotal: number };
    cwd: string;
    dataDir: string;
    mediaRoot: string;
    runtimeRoot: string;
    dataDirWritable: boolean;
  };
  scheduler: { running: boolean };
  engines: { availabilities: Record<string, boolean>; paths: Record<string, string> };
  database: {
    ok: boolean;
    latencyMs: number;
    counts: Record<string, number>;
    migrations: number;
    error?: string;
  };
  storage: {
    media: { files: number; bytes: number; capped: boolean };
    stationRuntime: { files: number; bytes: number; capped: boolean };
    mediaRows: number;
  };
  env: Array<{ key: string; present: boolean }>;
  stations: Array<{
    id: string;
    name: string;
    engine: string;
    port: number;
    status: string;
    engineRunning: boolean;
    autodjRunning: boolean;
    listening: boolean;
    lastError: string | null;
    logs: Array<{ file: string; tail: string | null }>;
  }>;
  error?: string;
};

function fmtUptime(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : `${m}m ${sec % 60}s`;
}

function fmtBytes(n: number): string {
  if (n >= 1073741824) return `${(n / 1073741824).toFixed(1)} GB`;
  if (n >= 1048576) return `${(n / 1048576).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

function kv(label: string, value: React.ReactNode) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1">
      <span className="text-xs uppercase tracking-wider text-muted">{label}</span>
      <span className="truncate text-sm">{value}</span>
    </div>
  );
}

export function AdminDebug() {
  const [data, setData] = useState<DebugData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/debug", { cache: "no-store" });
      const body = await res.json();
      if (!res.ok) setError(body.error || "Failed to load diagnostics.");
      else {
        setError(null);
        setData(body);
      }
    } catch {
      setError("Network error.");
    }
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, 30_000);
    return () => clearInterval(t);
  }, [load]);

  async function runReconcile() {
    setBusy(true);
    setNote(null);
    try {
      const res = await fetch("/api/admin/debug", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "reconcile" }),
      });
      const body = await res.json();
      if (!res.ok) setNote(`Reconcile failed: ${body.error || "unknown error"}`);
      else setNote(`Reconcile finished in ${body.tookMs}ms — engines re-checked.`);
    } catch {
      setNote("Reconcile failed: network error.");
    }
    await load();
    setBusy(false);
  }

  if (error && !data) return <div className="card p-6 text-[#ff8a80]">{error}</div>;
  if (!data) return <div className="card p-6 text-muted">Collecting diagnostics…</div>;

  const { runtime, scheduler, engines, database, storage, env, stations } = data;
  const present = env.filter((e) => e.present);
  const missing = env.filter((e) => !e.present);

  return (
    <div className="space-y-6">
      {error ? <div className="card p-4 text-sm text-[#ff8a80]">{error}</div> : null}

      {/* Controls */}
      <div className="card flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="text-sm text-muted">
          Snapshot taken {new Date(data.now).toLocaleTimeString()} · built in{" "}
          {data.snapshotMs}ms · refreshes every 30s
        </div>
        <div className="flex items-center gap-2">
          {note ? <span className="text-sm text-ok">{note}</span> : null}
          <button className="btn btn-ghost !py-1.5 !text-sm" onClick={load} disabled={busy}>
            Refresh now
          </button>
          <button className="btn btn-primary !py-1.5 !text-sm" onClick={runReconcile} disabled={busy}>
            {busy ? "Working…" : "Run reconcile now"}
          </button>
        </div>
      </div>

      {/* Runtime + scheduler */}
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="card p-6">
          <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="🖥️" />Runtime</h2>
          <div className="mt-3">
            {kv("Version", `${runtime.app} v${runtime.version}`)}
            {kv("Node", runtime.node)}
            {kv("Platform", runtime.platform)}
            {kv("PID", <code className="code">{runtime.pid}</code>)}
            {kv("Process uptime", fmtUptime(runtime.uptimeSec))}
            {kv("Memory (rss / heap)", `${runtime.memoryMb.rss} MB / ${runtime.memoryMb.heapUsed} of ${runtime.memoryMb.heapTotal} MB`)}
            {kv("Working dir", <code className="code truncate">{runtime.cwd}</code>)}
            {kv(
              "Data dir",
              <span className="flex items-center gap-2">
                <code className="code truncate">{runtime.dataDir}</code>
                <span className={`badge ${runtime.dataDirWritable ? "badge-ok" : "badge-error"}`}>
                  {runtime.dataDirWritable ? "writable" : "read-only"}
                </span>
              </span>
            )}
          </div>
        </div>

        <div className="card p-6">
          <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="⚙️" />Processes</h2>
          <div className="mt-3 flex flex-wrap gap-3">
            <span className={`badge ${scheduler.running ? "badge-ok" : "badge-error"}`}>
              scheduler {scheduler.running ? "running" : "stopped"}
            </span>
            {["icecast", "liquidsoap", "shoutcast"].map((e) => (
              <span key={e} className={`badge ${engines.availabilities[e] ? "badge-ok" : "badge-error"}`}>
                {e}: {engines.availabilities[e] ? "installed" : "missing"}
              </span>
            ))}
          </div>
          <div className="mt-4 space-y-1">
            {Object.entries(engines.paths).map(([name, p]) => (
              <div key={name} className="flex items-baseline justify-between gap-3">
                <span className="text-xs uppercase tracking-wider text-muted">{name}</span>
                <code className="code truncate text-[11px]">{p}</code>
              </div>
            ))}
          </div>
          <div className="mt-4 border-t border-edge pt-3">
            <h3 className="flex items-center gap-2 text-sm font-semibold"><HeadingIcon icon="💾" className="text-sm" />Storage</h3>
            <div className="mt-1">
              {kv("Media on disk", `${storage.media.files} files · ${fmtBytes(storage.media.bytes)}${storage.media.capped ? " (capped)" : ""}`)}
              {kv("Media library rows", storage.mediaRows)}
              {kv("Engine runtime files", `${storage.stationRuntime.files} files · ${fmtBytes(storage.stationRuntime.bytes)}`)}
            </div>
          </div>
        </div>
      </div>

      {/* Database */}
      <div className="card p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="🗄️" />Database</h2>
          <span className={`badge ${database.ok ? "badge-ok" : "badge-error"}`}>
            {database.ok ? `reachable · ${database.latencyMs}ms` : "unreachable"}
          </span>
        </div>
        {database.error ? <p className="mt-3 text-sm text-[#ff8a80]">{database.error}</p> : null}
        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {Object.entries(database.counts).map(([table, n]) => (
            <div key={table} className="rounded-lg border border-edge bg-raised p-3">
              <div className="truncate text-[11px] uppercase tracking-wider text-muted">{table}</div>
              <div className="text-xl font-bold">{n}</div>
            </div>
          ))}
        </div>
        <p className="mt-3 text-xs text-muted">{database.migrations} migrations applied</p>
      </div>

      {/* Environment keys (names only) */}
      <div className="card p-6">
        <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="🧪" />Environment keys</h2>
        <p className="mt-1 text-sm text-muted">
          Names only — values are never read or displayed here.
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          {present.map((e) => (
            <span key={e.key} className="badge badge-ok" title="set">
              {e.key}
            </span>
          ))}
          {missing.map((e) => (
            <span key={e.key} className="badge badge-stopped" title="not set">
              {e.key}
            </span>
          ))}
        </div>
        <p className="mt-3 text-xs text-muted">
          Green = set · grey = not set ({present.length}/{env.length} present)
        </p>
      </div>

      {/* Station logs */}
      <div className="card p-6">
        <div className="flex items-center justify-between gap-3">
          <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="📻" />Station engines &amp; logs</h2>
          <span className="text-xs text-muted">last 12 lines per log file</span>
        </div>
        {stations.length === 0 ? (
          <p className="mt-4 text-sm text-muted">No stations yet.</p>
        ) : (
          <div className="mt-4 space-y-4">
            {stations.map((st) => (
              <div key={st.id} className="rounded-lg border border-edge bg-raised p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold">{st.name}</span>
                  <code className="code text-[11px]">
                    :{st.port} · {st.engine}
                  </code>
                  <span
                    className={`badge ${
                      st.engineRunning ? "badge-ok" : st.status === "running" ? "badge-ember" : "badge-stopped"
                    }`}
                  >
                    {st.engineRunning ? "running" : st.status === "running" ? "starting?" : st.status}
                  </span>
                  {st.autodjRunning ? <span className="badge badge-ok">autodj</span> : null}
                  {st.listening ? <span className="badge badge-live">listening</span> : null}
                </div>
                {st.lastError ? (
                  <pre className="codeblock mt-3 whitespace-pre-wrap text-xs text-[#ff8a80]">{st.lastError}</pre>
                ) : null}
                {st.logs.length > 0 ? (
                  <div className="mt-3 space-y-2">
                    {st.logs.map((l) => (
                      <details key={l.file}>
                        <summary className="cursor-pointer text-xs text-muted hover:text-foreground">
                          {l.file}
                        </summary>
                        <pre className="codeblock mt-2 max-h-64 overflow-auto whitespace-pre-wrap text-[11px]">
                          {l.tail}
                        </pre>
                      </details>
                    ))}
                  </div>
                ) : (
                  <p className="mt-2 text-xs text-muted">No log files written yet.</p>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
