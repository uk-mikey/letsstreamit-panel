"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { StatusBadge } from "@/components/ui";
// The engine cards below are built from this list rather than from a hard-coded
// array of ids, so a new engine (Icecast KH) shows up here the moment it exists
// instead of when somebody remembers to add it.
import { ENGINE_INFO, VIDEO_ENGINES, engineLabel } from "@/lib/engines";
// The machine's own numbers: the thresholds, the wording and the formatting all
// live in this pure module (src/lib/server-load.ts), which the server fills from
// `serverInfo()` and the station pages read for their own storage panel — so
// "Busy" and "92% used" mean the same thing everywhere.
import {
  CRITICAL_FREE_BYTES,
  formatBytes,
  formatLoad,
  formatUptime,
  loadBandLabel,
  loadTone,
  usageTone,
  type ServerLoad,
} from "@/lib/server-load";
import { Fact, Meter, toneBadge } from "@/components/usage";
import { ReleaseCheck } from "@/components/release-check";
import { PanelUrlCheck } from "@/components/panel-url-check";
// Which ports the panel answers on, and the wording for them — the same pure
// module the setup wizard and the run-time listener read.
import { portsLabel, privilegedPortNote } from "@/lib/panel-ports";

/**
 * A small emoji per engine, in the same pixel-ish treatment as the section
 * bookmarks — it reads as an icon on the admin surface, not as a chat emoji.
 * Kept here rather than on ENGINE_INFO because it is a presentation choice of
 * this roll call, not a fact about the engine.
 */
const ENGINE_ICONS: Record<string, string> = {
  icecast: "🧊",
  "icecast-kh": "🧊",
  rsas: "🚀",
  hls: "📺",
  shoutcast: "📻",
  shoutcast1: "📻",
  liquidsoap: "🎛️",
  mediamtx: "🎥",
  srs: "📹",
  red5: "🎬",
  red5free: "🎬",
  nginx: "🌐",
};

/** Engine id → icon; a family the panel does not know still gets one. */
function engineIcon(id: string): string {
  return ENGINE_ICONS[id] ?? "📡";
}

type Health = {
  now: string;
  engines: Record<string, boolean>;
  enginePaths: Record<string, string>;
  /** `missing`, `not-executable`, `missing-loader`, or null when it runs. */
  engineTrouble?: Record<string, "missing" | "not-executable" | "missing-loader" | null>;
  video: {
    mediamtx: boolean;
    srs: boolean;
    red5: boolean;
    red5free: boolean;
    nginx: boolean;
    ffmpeg: boolean;
    ingestRunning: boolean;
    ingestRunningByEngine?: {
      mediamtx: boolean;
      srs: boolean;
      red5: boolean;
      red5free: boolean;
      nginx: boolean;
    };
    paths: {
      mediamtx: string;
      srs: string;
      red5: string;
      red5free: string;
      nginx: string;
      ffmpeg: string;
    };
    /** Video stations on this server, how many are broadcasting, viewers. */
    stations: number;
    live: number;
    viewers: number;
  };
  /** Load, memory, the data volume and the facts that identify this server. */
  server: {
    host: string;
    platform: string;
    /** The distribution's name, e.g. Ubuntu 22.04.5 LTS; "" when unreadable. */
    os: string;
    kernel: string;
    arch: string;
    cpuModel: string;
    cpuCount: number;
    node: string;
    uptimeSec: number;
    dataDir: string;
    load: ServerLoad;
  };
  portRange: { min: number; max: number };
  /** Where the panel is reachable — the process's own port plus any extra. */
  panel: {
    choice: string;
    internalPort: number;
    desired: number[];
    extra: Array<{ port: number; state: "listening" | "failed" | "stopped"; detail: string; requests: number }>;
    answering: number[];
    ok: boolean;
    /**
     * Whether this process may bind a port below 1024 at all — root, or
     * CAP_NET_BIND_SERVICE. The card needs it to tell "the port is busy" apart
     * from "this panel could never have opened it", which are two different
     * sentences and two different fixes.
     */
    privileged?: boolean;
    /**
     * What is serving https for this panel's own domain, if anything
     * (src/lib/panel-listener.ts) — the half an operator comes here for after
     * issuing a certificate that reached the streams and nothing else.
     */
    tls?: {
      ports: number[];
      serving: boolean;
      certificate: { installed: boolean; domain: string | null; notAfter: string | null };
      sentence: string;
    };
  };
  counts: { stations: number; running: number; users: number; listeners: number };
  stations: Array<{
    id: string;
    name: string;
    engine: string;
    kind: string;
    port: number;
    status: string;
    engineRunning: boolean;
    autodjRunning: boolean;
    listening: boolean;
    /** Audio station: null. Video station: is its ingest path publishing. */
    live: boolean | null;
    viewers: number | null;
    lastError: string | null;
  }>;
  smtpConfigured: boolean;
  node: string;
  uptimeSec: number;
  /** The panel's own version, so the Server card can name the release. */
  release: string;
  error?: string;
};

export function AdminHealth() {
  const [health, setHealth] = useState<Health | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    async function load() {
      try {
        const res = await fetch("/api/admin/health");
        const data = await res.json();
        if (!alive) return;
        if (!res.ok) setError(data.error || "Failed to load health.");
        else setHealth(data);
      } catch {
        if (alive) setError("Network error.");
      }
    }
    load();
    const t = setInterval(load, 10_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  if (error) return <div className="card p-6 text-[#ff8a80]">{error}</div>;
  if (!health) return <div className="card p-6 text-muted">Loading health data…</div>;

  const load = health.server.load;
  const disk = load.disk;
  // Only a port that really cannot be opened is a problem for this card. A port
  // the panel is answering on is not one however the listener was bound, and a
  // port whose listener has not come up yet is a state, not an error — the old
  // filter treated every state but "listening" as a failure and put a red
  // "Nothing was opened on port 80" on the overview of a healthy panel.
  const portProblems = health.panel.extra.filter(
    (one) => one.state === "failed" && !health.panel.answering.includes(one.port)
  );

  return (
    <div className="space-y-6">
      {/* Stat tiles */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[
          { icon: "📻", label: "Stations", value: health.counts.stations, meta: `${health.counts.running} running` },
          { icon: "🎧", label: "Live listeners", value: health.counts.listeners, meta: "sum across stations" },
          {
            icon: "🎥",
            label: "Live video",
            value: health.video.live,
            meta: `${health.video.viewers} viewers · ${health.video.stations} video stations`,
          },
          { icon: "👥", label: "Users", value: health.counts.users, meta: "registered accounts" },
          {
            icon: "🔌",
            label: "Port range",
            value: `${health.portRange.min}–${health.portRange.max}`,
            meta: "allocation pool",
          },
          // How hard the machine is working, and how much room is left on the
          // volume everything is written to — the two numbers that explain a
          // server-wide slowdown, on the overview rather than one click down.
          {
            icon: "📈",
            label: "Server load",
            value: `${load.loadPercent}%`,
            meta: `${load.cpuCount} vCPU · ${loadBandLabel(load.band).toLowerCase()}`,
          },
          {
            icon: "💾",
            label: "Disk free",
            value: disk ? formatBytes(disk.freeBytes) : "Unknown",
            meta: disk
              ? `${disk.usedPercent}% of ${formatBytes(disk.totalBytes)} used`
              : "the volume could not be measured",
          },
        ].map((t) => (
          <div key={t.label} className="card p-5">
            <div className="flex items-center gap-2">
              <span
                aria-hidden
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-edge bg-raised text-sm leading-none"
              >
                {t.icon}
              </span>
              <div className="text-xs font-semibold uppercase tracking-wider text-muted">{t.label}</div>
            </div>
            <div className="mt-1.5 text-3xl font-extrabold">{t.value}</div>
            <div className="mt-0.5 text-xs text-muted">{t.meta}</div>
          </div>
        ))}
      </div>

      {/* The machine itself. It sits above the engine roll call because
          "is the box out of memory or disk" is the first question when several
          stations misbehave at once, and every figure here comes from the
          kernel rather than from a station's own process. */}
      <div className="card p-6 scroll-mt-20">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="server" className="flex items-center gap-2 font-bold">
            <span aria-hidden className="text-base leading-none">🖥️</span>
            Server
          </h2>
          <span className={`badge ${toneBadge(loadTone(load.band))}`}>
            {loadBandLabel(load.band)} · {load.loadPercent}%
          </span>
        </div>

        <div className="mt-4 grid gap-6 lg:grid-cols-2">
          <div className="space-y-5">
            <div>
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-xs">
                <span className="font-semibold text-muted">Load average (1 · 5 · 15 min)</span>
                <span className="font-mono">{formatLoad(load)}</span>
              </div>
              <p className="mt-1.5 text-[11px] leading-relaxed text-muted">
                Across {load.cpuCount} vCPU, the last minute is {load.loadPercent}% of what every
                core can carry — 100% means each core has one task waiting.
              </p>
            </div>

            <Meter
              label="Memory"
              usedBytes={load.memory.usedBytes}
              totalBytes={load.memory.totalBytes}
              percent={load.memory.usedPercent}
              tone={usageTone(load.memory.usedPercent)}
              format={formatBytes}
              note={`${formatBytes(load.memory.freeBytes)} free (page cache counts as used, as in free -m)`}
            />

            {/* A port the operator asked for but that is not up. Which port, and
                where to read about it — the explanation (privilege, a certificate
                not issued yet, another service holding it, what to do about each)
                belongs on the screen that owns the choice, so this card names the
                port and links there rather than carrying a second copy of it. */}
            {portProblems.length > 0 ? (
              <div className="rounded-lg border border-flame/40 bg-flame/10 p-3">
                {portProblems.map((one, index) => (
                  <div key={one.port} className={index === 0 ? undefined : "mt-2"}>
                    <p className="text-[11px] leading-relaxed text-[#ff8a80]">
                      Port {one.port} is not open.
                    </p>
                    {/* The reason, not just the verdict: "not open" on its own
                        was the whole message, and it reads the same whether the
                        port is held by nginx, needs a certificate, or this
                        panel never had the privilege to bind it. */}
                    <p className="mt-0.5 text-[11px] leading-relaxed text-muted">
                      {health.panel.privileged === false && one.port < 1024
                        ? privilegedPortNote(one.port)
                        : one.detail}
                    </p>
                  </div>
                ))}
                <Link
                  className="mt-1.5 inline-block text-[11px] font-semibold text-ember underline decoration-dotted hover:text-foreground"
                  href="/admin/settings#panel-ports"
                >
                  Admin → Server settings → Panel ports
                </Link>
              </div>
            ) : null}

            {disk ? (
              <Meter
                label="Data volume"
                usedBytes={disk.usedBytes}
                totalBytes={disk.totalBytes}
                percent={disk.usedPercent}
                tone={usageTone(disk.usedPercent)}
                format={formatBytes}
                note={
                  disk.freeBytes <= CRITICAL_FREE_BYTES
                    ? `Only ${formatBytes(disk.freeBytes)} left — uploads to station libraries are refused before this fills, and engine logs have nowhere to go.`
                    : `${formatBytes(disk.freeBytes)} free for media, engine runtime and logs.`
                }
              />
            ) : (
              <p className="text-xs leading-relaxed text-muted">
                The size of the volume holding {health.server.dataDir} could not be read on this
                platform; free space was still measured where a station needs it.
              </p>
            )}
          </div>

          <dl className="grid grid-cols-1 content-start gap-x-6 gap-y-4 sm:grid-cols-2">
            <Fact label="Hostname" value={health.server.host} />
            <Fact label="Operating system" value={health.server.os || health.server.platform} />
            <Fact label="Kernel" value={`${health.server.kernel} · ${health.server.arch}`} />
            <Fact label="CPU" value={`${health.server.cpuModel} · ${load.cpuCount} vCPU`} />
            <Fact label="Node" value={health.server.node} />
            <Fact
              label="Panel ports"
              value={portsLabel(health.panel.answering)}
            />
            {/* Whether the panel's own domain is served over https, and by what:
                a certificate that only reached the streams is the state this
                answers, so "not by the panel" says which way to look. */}
            <Fact
              label="HTTPS"
              value={
                health.panel.tls?.serving
                  ? `https://${health.panel.tls.certificate.domain ?? "this host"} on port ${portsLabel(health.panel.tls.ports)}`
                  : health.panel.tls?.ports.includes(443)
                    ? "Port 443 is waiting for a certificate — Admin → SSL"
                    : "Not served by the panel (443 is not one of its ports)"
              }
            />
            <Fact label="Panel uptime" value={formatUptime(health.uptimeSec)} />
            {/* The running version lives here, beside the rest of what this box
                is, and the update check sits with it instead of in the nav bar. */}
            <ReleaseCheck version={health.release} />
            {/* What a visitor sees at the panel's public address — the check
                warns when stock nginx answers there instead of the panel. */}
            <PanelUrlCheck />
            <Fact label="Data directory" value={health.server.dataDir} />
            <Fact
              label="Disk free"
              value={disk ? `${formatBytes(disk.freeBytes)} of ${formatBytes(disk.totalBytes)}` : "Unknown"}
            />
          </dl>
        </div>
      </div>

      {/* Engines */}
      <div className="card p-6 scroll-mt-20">
        <h2 id="engines" className="flex items-center gap-2 font-bold">
          <span aria-hidden className="text-base leading-none">⚙️</span>
          Streaming engines
        </h2>
        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          {ENGINE_INFO.map((engine) => {
            const ok = health.engines[engine.id];
            const trouble = health.engineTrouble?.[engine.id] ?? null;
            return (
              <div key={engine.id} className="rounded-lg border border-edge bg-raised p-4">
                <div className="flex items-center justify-between gap-2">
                  {/* The name an operator knows, not the id — DNAS 2, the legacy
                      1.9.8 and the KH fork are different servers. */}
                  <span className="flex min-w-0 items-center gap-2">
                    <span aria-hidden className="text-base leading-none">{engineIcon(engine.id)}</span>
                    <span className="font-semibold">{engine.label}</span>
                  </span>
                  <span className={`badge shrink-0 ${ok ? "badge-ok" : "badge-error"}`}>
                    {ok
                      ? "installed"
                      : trouble === "missing-loader"
                        ? "needs 32-bit libc"
                        : trouble === "not-executable"
                          ? "not runnable"
                          : "missing"}
                  </span>
                </div>
                <code className="mt-2 block truncate font-mono text-[11px] text-muted">
                  {health.enginePaths[engine.id]}
                </code>
                {/* The binary is present and cannot run: say so, and say the
                    fix, rather than letting "missing" send an operator back to
                    the installer for a file that is already on disk. */}
                {!ok && trouble === "missing-loader" ? (
                  <p className="mt-1.5 text-[11px] leading-relaxed text-muted">
                    the file is there but its 32-bit loader is missing — install{" "}
                    <code className="font-mono">libc6-i386</code> (Debian/Ubuntu) or{" "}
                    <code className="font-mono">glibc.i686</code> (RHEL/Fedora), then restart the panel
                  </p>
                ) : !ok && trouble === "not-executable" ? (
                  <p className="mt-1.5 text-[11px] leading-relaxed text-muted">
                    the file is there without its executable bit — {" "}
                    <code className="font-mono">chmod +x {health.enginePaths[engine.id]}</code>
                  </p>
                ) : null}
              </div>
            );
          })}
          {/* Video is not one process any more: MediaMTX, SRS, Red5 Pro,
              Red5 Free and NGINX RTMP each have their own binary and RTMP
              listener, and a station names the one it uses. Show all, with the two facts that
              matter for each — is the installation there, and is that server
              up. */}
          <div className="rounded-lg border border-edge bg-raised p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-2 font-semibold">
                <span aria-hidden className="text-base leading-none">🎥</span>
                Live video
              </span>
              <span className="text-[11px] text-muted">
                {health.video.stations === 0
                  ? "No video stations yet."
                  : `${health.video.live} of ${health.video.stations} live · ${health.video.viewers} connected`}
              </span>
            </div>
            <div className="mt-3 space-y-3">
              {VIDEO_ENGINES.map((engine) => {
                const installed = health.video[engine.id];
                const running =
                  health.video.ingestRunningByEngine?.[engine.id] ??
                  (engine.id === "mediamtx" ? health.video.ingestRunning : false);
                return (
                  <div key={engine.id}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-1.5 text-sm font-semibold">
                        <span aria-hidden className="text-sm leading-none">{engineIcon(engine.id)}</span>
                        {engine.label}
                      </span>
                      <span className="flex shrink-0 gap-1.5">
                        <span className={`badge ${installed ? "badge-ok" : "badge-error"}`}>
                          {installed ? "installed" : "missing"}
                        </span>
                        <span className={`badge ${running ? "badge-ok" : "badge-stopped"}`}>
                          {running ? "running" : "stopped"}
                        </span>
                      </span>
                    </div>
                    <code className="mt-1 block truncate font-mono text-[11px] text-muted">
                      {health.video.paths[engine.id]}
                    </code>
                  </div>
                );
              })}
            </div>
            <p className="mt-3 text-[11px] text-muted">
              RTMP in from OBS, HLS out to viewers. Viewer counts are the ingest&apos;s
              connected readers; HLS playback itself is served by the panel proxy.
            </p>
          </div>
        </div>
        <div className="mt-4 flex flex-wrap gap-4 text-xs text-muted">
          {/* Node and the panel's own uptime moved to the Server card above,
              where they sit with the rest of the machine's facts. */}
          <span>
            SMTP:{" "}
            {health.smtpConfigured ? (
              <span className="text-ok">configured</span>
            ) : (
              <span className="text-ember">not set (emails logged to console)</span>
            )}
          </span>
        </div>
      </div>

      {/* Station processes */}
      <div className="card p-6 scroll-mt-20">
        <div className="flex items-center justify-between">
          <h2 id="stations" className="flex items-center gap-2 font-bold">
            <span aria-hidden className="text-base leading-none">📻</span>
            Station processes
          </h2>
          <span className="text-xs text-muted">refreshes every 10s</span>
        </div>
        {health.stations.length === 0 ? (
          <p className="mt-4 text-sm text-muted">No stations yet.</p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="data">
              <thead>
                <tr>
                  <th>Station</th>
                  <th>Engine</th>
                  <th>Kind</th>
                  <th>Port</th>
                  <th>Status</th>
                  <th>Engine</th>
                  <th>AutoDJ</th>
                  <th>Listening</th>
                  <th>Viewers</th>
                </tr>
              </thead>
              <tbody>
                {health.stations.map((st) => (
                  <tr key={st.id}>
                    <td className="font-medium">{st.name}</td>
                    <td className="text-muted">{engineLabel(st.engine)}</td>
                    <td className="capitalize text-muted">{st.kind}</td>
                    <td className="font-mono text-xs">{st.port}</td>
                    <td>
                      <StatusBadge status={st.status} />
                    </td>
                    <td>
                      <span className={`badge ${st.engineRunning ? "badge-ok" : "badge-stopped"}`}>
                        {st.engineRunning ? "up" : "down"}
                      </span>
                    </td>
                    <td>
                      <span className={`badge ${st.autodjRunning ? "badge-ok" : "badge-stopped"}`}>
                        {st.autodjRunning ? "up" : "down"}
                      </span>
                    </td>
                    <td>{st.listening ? "yes" : "no"}</td>
                    {/* A radio station's audience is the Live listeners tile;
                        this column is the one that means the ingest path. */}
                    <td className="text-muted">
                      {st.live === null
                        ? "—"
                        : st.live
                          ? `${st.viewers ?? 0} live`
                          : "off air"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {health.stations.some((s) => s.lastError) ? (
          <div className="mt-4 space-y-2">
            {health.stations
              .filter((s) => s.lastError)
              .map((s) => (
                <div key={s.id}>
                  <div className="text-xs font-semibold text-[#ff8a80]">{s.name}</div>
                  <pre className="max-h-24 overflow-auto rounded bg-raised p-2 text-[11px] text-[#ff8a80]">
                    {s.lastError}
                  </pre>
                </div>
              ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}
