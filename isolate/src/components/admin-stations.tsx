"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Alert, StatusBadge } from "@/components/ui";

type StationRow = {
  id: string;
  userId: string;
  ownerEmail: string | null;
  name: string;
  engine: string;
  mount: string;
  port: number;
  status: string;
  autodjEnabled: boolean;
  maxListeners: number;
  lastError: string | null;
  createdAt: string;
};

export function AdminStationsTable() {
  const router = useRouter();
  const [rows, setRows] = useState<StationRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    async function load() {
      try {
        const res = await fetch("/api/admin/stations");
        const data = await res.json();
        if (!alive) return;
        if (!res.ok) setError(data.error || "Failed to load stations.");
        else setRows(data.stations);
      } catch {
        if (alive) setError("Network error.");
      }
    }
    load();
    const t = setInterval(load, 15_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  async function call(id: string, action: "start" | "stop") {
    setBusy(id + action);
    setError(null);
    try {
      const res = await fetch(`/api/stations/${id}/${action}`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) setError(data.error || "Action failed.");
      else {
        setRows((prev) =>
          (prev || []).map((r) => (r.id === id ? { ...r, status: action === "start" ? "running" : "stopped" } : r))
        );
      }
    } catch {
      setError("Network error.");
    }
    setBusy(null);
    router.refresh();
  }

  async function autodj(id: string, action: "start" | "stop" | "restart") {
    setBusy(id + "autodj-" + action);
    setError(null);
    try {
      const res = await fetch(`/api/stations/${id}/autodj`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const data = await res.json();
      if (!res.ok) setError(data.error || "Action failed.");
      else {
        setRows((prev) =>
          (prev || []).map((r) =>
            r.id === id ? { ...r, autodjEnabled: action !== "stop" } : r
          )
        );
      }
    } catch {
      setError("Network error.");
    }
    setBusy(null);
    router.refresh();
  }

  async function remove(id: string, name: string) {
    if (!confirm(`Delete station "${name}" and all of its media?`)) return;
    setBusy(id + "delete");
    try {
      const res = await fetch(`/api/stations/${id}`, { method: "DELETE" });
      if (res.ok) setRows((prev) => (prev || []).filter((r) => r.id !== id));
      else {
        const data = await res.json();
        setError(data.error || "Delete failed.");
      }
    } catch {
      setError("Network error.");
    }
    setBusy(null);
  }

  if (error) return <Alert>{error}</Alert>;
  if (!rows) return <div className="card p-6 text-muted">Loading stations…</div>;
  if (rows.length === 0) return <div className="card p-6 text-muted">No stations on this server yet.</div>;

  return (
    <div className="card overflow-x-auto p-6">
      <table className="data">
        <thead>
          <tr>
            <th>Station</th>
            <th>Owner</th>
            <th>Engine</th>
            <th>Port</th>
            <th>Status</th>
            <th>AutoDJ</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td>
                <div className="font-medium">{r.name}</div>
                {r.lastError ? (
                  <div className="max-w-xs truncate text-[11px] text-[#ff8a80]">{r.lastError}</div>
                ) : null}
              </td>
              <td className="text-muted">{r.ownerEmail ?? "—"}</td>
              <td className="capitalize text-muted">{r.engine}</td>
              <td className="font-mono text-xs">{r.port}</td>
              <td>
                <StatusBadge status={r.status} autodj={r.autodjEnabled} />
              </td>
              <td>
                <span className={`badge ${r.autodjEnabled ? "badge-ok" : "badge-stopped"}`}>
                  {r.autodjEnabled ? "on" : "off"}
                </span>
                <div className="mt-1 flex flex-wrap gap-1">
                  <button
                    className="btn btn-ghost !py-1 !px-2 !text-xs"
                    title="Start AutoDJ"
                    disabled={busy !== null}
                    onClick={() => autodj(r.id, "start")}
                  >
                    Start
                  </button>
                  <button
                    className="btn btn-ghost !py-1 !px-2 !text-xs"
                    title="Stop AutoDJ"
                    disabled={busy !== null}
                    onClick={() => autodj(r.id, "stop")}
                  >
                    Stop
                  </button>
                  <button
                    className="btn btn-ghost !py-1 !px-2 !text-xs"
                    title="Restart AutoDJ"
                    disabled={busy !== null}
                    onClick={() => autodj(r.id, "restart")}
                  >
                    Restart
                  </button>
                </div>
              </td>
              <td>
                <div className="flex justify-end gap-2">
                  {/* Manage opens the station's own dashboard, where an admin
                      has the same access as the owner: media, playlists,
                      rotation, schedules, settings and branding. */}
                  <Link
                    href={`/dashboard/stations/${r.id}`}
                    className="btn btn-ghost !py-1 !px-2 !text-xs"
                    title="Open this station's dashboard"
                  >
                    Manage
                  </Link>
                  {r.status === "running" ? (
                    <button
                      className="btn btn-danger !py-1 !px-2 !text-xs"
                      disabled={busy !== null}
                      onClick={() => call(r.id, "stop")}
                    >
                      Stop
                    </button>
                  ) : (
                    <button
                      className="btn btn-primary !py-1 !px-2 !text-xs"
                      disabled={busy !== null}
                      onClick={() => call(r.id, "start")}
                    >
                      Start
                    </button>
                  )}
                  {/* Tune-in link: the same public HTTPS stream listeners use. */}
                  {r.status === "running" ? (
                    <a
                      href={`/api/stations/${r.id}/stream`}
                      target="_blank"
                      rel="noreferrer"
                      className="btn btn-ghost !py-1 !px-2 !text-xs"
                      title="Open the station's public tune-in link"
                    >
                      Tune in
                    </a>
                  ) : null}
                  <button
                    className="btn btn-ghost !py-1 !px-2 !text-xs"
                    onClick={() => remove(r.id, r.name)}
                    disabled={busy !== null}
                  >
                    Delete
                  </button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
