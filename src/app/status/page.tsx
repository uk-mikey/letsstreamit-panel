import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { statusSnapshot } from "@/lib/status";
import { engineLabel } from "@/lib/engines";
import { Logo } from "@/components/ui";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Status",
  description: "Live status of this LetsStreamIt panel, its database, scheduler and every station engine.",
};

function ago(ms: number | null): string {
  if (ms === null) return "never";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  return `${Math.round(m / 60)}h ago`;
}

/**
 * Public status page (feature 2). Renders without any third-party service: the
 * panel's own database, scheduler and engines. When UptimeRobot is configured
 * the external monitors are listed too, which is what proves the box is
 * reachable from the outside.
 */
export default async function StatusPage() {
  const h = await headers();
  const snapshot = await statusSnapshot(h.get("x-forwarded-host") || h.get("host"));
  const onAir = snapshot.stations.filter((s) => s.onAir).length;

  return (
    <div className="min-h-screen text-foreground">
      <header className="sticky top-0 z-40 border-b border-edge bg-background/80 backdrop-blur">
        <div className="mx-auto flex max-w-4xl items-center justify-between px-5 py-3.5">
          <Link href="/">
            <Logo />
          </Link>
          <nav className="flex items-center gap-4 text-sm">
            <Link href="/stations" className="text-muted hover:text-foreground">
              Directory
            </Link>
            <a href="/api/status" className="text-muted hover:text-foreground">
              JSON
            </a>
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-4xl px-5 py-10">
        <span className={`badge ${snapshot.ok ? "badge-ok" : "badge-error"}`}>
          {snapshot.ok ? "All systems go" : "Degraded"}
        </span>
        <h1 className="mt-4 text-4xl font-extrabold tracking-tight">Panel status</h1>
        <p className="mt-3 max-w-2xl text-muted">
          Live health of the control plane and every streaming engine on it — updated on every load.
        </p>

        <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="card p-5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-muted">Database</div>
            <div className="mt-1.5 text-lg font-bold">
              {snapshot.panel.database === "up" ? "Connected" : "Unreachable"}
            </div>
            <p className="mt-1 text-xs text-muted">
              {snapshot.panel.databaseLatencyMs !== null
                ? `${snapshot.panel.databaseLatencyMs} ms · ${snapshot.panel.url}`
                : snapshot.panel.url}
            </p>
          </div>
          <div className="card p-5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-muted">Scheduler</div>
            <div className="mt-1.5 text-lg font-bold">
              {snapshot.panel.scheduler.stale ? "Stalled" : "Running"}
            </div>
            <p className="mt-1 text-xs text-muted">
              last tick {ago(snapshot.panel.scheduler.lastPingAgoMs)} · {snapshot.panel.scheduler.ticks} ticks
              {snapshot.panel.scheduler.configured ? " · heartbeat on" : ""}
            </p>
          </div>
          <div className="card p-5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-muted">Stations</div>
            <div className="mt-1.5 text-lg font-bold">
              {onAir} on air / {snapshot.stations.length}
            </div>
            <p className="mt-1 text-xs text-muted">engines supervised by this panel</p>
          </div>
          <div className="card p-5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-muted">Server IP</div>
            <div className="mt-1.5 break-all font-mono text-lg font-bold">{snapshot.panel.ip}</div>
            <p className="mt-1 text-xs text-muted">port {snapshot.panel.port} · public address of this panel</p>
          </div>
        </div>

        <h2 className="mt-10 text-lg font-bold">Stations</h2>
        {snapshot.panel.database !== "up" ? (
          <p className="mt-2 text-sm text-muted">
            The database is unreachable, so station ports cannot be listed right now.
          </p>
        ) : snapshot.stations.length === 0 ? (
          <p className="mt-2 text-sm text-muted">No stations on this panel yet.</p>
        ) : (
          <div className="card mt-3 overflow-x-auto p-0">
            <table className="data w-full">
              <thead>
                <tr>
                  <th>Station</th>
                  <th>Engine</th>
                  <th>Port</th>
                  <th>State</th>
                  <th>Listeners</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {snapshot.stations.map((st) => (
                  <tr key={st.id}>
                    <td>
                      <Link href={`/s/${st.slug || st.id}`} className="font-medium hover:text-ember">
                        {st.name}
                      </Link>
                    </td>
                    <td className="text-muted">{engineLabel(st.engine)}</td>
                    <td className="font-mono text-xs">{st.port}</td>
                    <td>
                      <span className={`badge ${st.onAir ? "badge-live" : "badge-stopped"}`}>
                        {st.onAir ? "on air" : "off air"}
                      </span>
                    </td>
                    <td>{st.listeners ?? "—"}</td>
                    <td className="text-right">
                      <a
                        href={st.statusPageUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="text-xs text-muted underline hover:text-foreground"
                      >
                        engine page
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <h2 className="mt-10 text-lg font-bold">External monitors</h2>
        {!snapshot.uptime.configured ? (
          <p className="mt-2 text-sm text-muted">
            Not configured — set <code className="code">UPTIMEROBOT_API_KEY</code> to watch this panel and every
            engine from outside, then sync the monitors from Admin → Integrations.
          </p>
        ) : snapshot.uptime.error ? (
          <p className="mt-2 text-sm text-[#ff8a80]">{snapshot.uptime.error}</p>
        ) : snapshot.uptime.monitors.length === 0 ? (
          <p className="mt-2 text-sm text-muted">
            No monitors yet — run <strong className="text-foreground">Sync monitors</strong> in Admin →
            Integrations.
          </p>
        ) : (
          <div className="card mt-3 overflow-x-auto p-0">
            <table className="data w-full">
              <thead>
                <tr>
                  <th>Check</th>
                  <th>Target</th>
                  <th>State</th>
                  <th>7-day uptime</th>
                </tr>
              </thead>
              <tbody>
                {snapshot.uptime.monitors.map((m) => (
                  <tr key={m.name}>
                    <td className="font-medium">{m.name}</td>
                    <td className="truncate font-mono text-xs text-muted">{m.url}</td>
                    <td>
                      <span
                        className={`badge ${
                          m.state === "up" ? "badge-ok" : m.state === "down" ? "badge-error" : "badge-stopped"
                        }`}
                      >
                        {m.state}
                      </span>
                    </td>
                    <td className="text-muted">{m.uptime ? `${Number(m.uptime).toFixed(2)}%` : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <p className="mt-10 text-xs text-muted">
          Machine-readable at <a href="/api/status" className="underline hover:text-foreground">/api/status</a> ·
          liveness probe at <a href="/api/health" className="underline hover:text-foreground">/api/health</a> ·
          checked {new Date(snapshot.at).toLocaleTimeString()}
        </p>
      </main>
    </div>
  );
}
