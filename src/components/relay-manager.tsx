"use client";

import { useEffect, useState } from "react";
import { Alert } from "@/components/ui";
import { HeadingIcon } from "@/components/heading-icon";

type Relay = {
  id: string;
  name: string;
  host: string;
  port: number;
  mount: string;
  status: string;
  lastCheckedAt: string | null;
  instructions: string;
};

/**
 * Relay nodes (feature 14) — mirrors of this station on other Icecast boxes,
 * with the exact config snippet for each node and a reachability check.
 */
export function RelayManager({ stationId }: { stationId: string }) {
  const [relays, setRelays] = useState<Relay[]>([]);
  const [origin, setOrigin] = useState<{ host: string; port: number } | null>(null);
  const [name, setName] = useState("");
  const [host, setHost] = useState("");
  const [port, setPort] = useState("8000");
  const [mount, setMount] = useState("/stream");
  const [open, setOpen] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function load() {
    try {
      const res = await fetch(`/api/stations/${stationId}/relays`, { cache: "no-store" });
      const data = (await res.json()) as { relays?: Relay[]; originHost?: string; originPort?: number };
      setRelays(data.relays || []);
      if (data.originHost) setOrigin({ host: data.originHost, port: data.originPort || 8000 });
    } catch {
      setMsg({ kind: "err", text: "Could not load relays." });
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stationId]);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch(`/api/stations/${stationId}/relays`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, host, port: Number(port), mount }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) setMsg({ kind: "err", text: data.error || "Could not add that relay." });
      else {
        setMsg({ kind: "ok", text: "Relay added — paste the snippet into that node's icecast.xml." });
        setName("");
        setHost("");
        await load();
      }
    } catch {
      setMsg({ kind: "err", text: "Network error — try again." });
    }
    setBusy(false);
  }

  async function check(id?: string) {
    setBusy(true);
    try {
      await fetch(`/api/stations/${stationId}/relays${id ? `?relayId=${id}` : ""}`, { method: "PATCH" });
      await load();
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    setBusy(true);
    try {
      await fetch(`/api/stations/${stationId}/relays?relayId=${id}`, { method: "DELETE" });
      await load();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="📡" />Relay nodes</h2>
          <p className="mt-1 text-sm text-muted">
            Mirror the stream on extra servers so listeners connect to the nearest one.
            {origin ? (
              <>
                {" "}
                Origin: <span className="code">{origin.host}:{origin.port}</span>
              </>
            ) : null}
          </p>
        </div>
        {relays.length > 0 ? (
          <button className="btn btn-ghost !py-1.5 !text-sm" onClick={() => check()} disabled={busy}>
            Check all
          </button>
        ) : null}
      </div>

      {msg ? <div className="mt-3"><Alert kind={msg.kind === "ok" ? "ok" : undefined}>{msg.text}</Alert></div> : null}

      <form onSubmit={add} className="mt-4 grid gap-3 sm:grid-cols-4">
        <label className="block">
          <span className="mb-1 block text-sm font-semibold">Name</span>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} placeholder="EU node" />
        </label>
        <label className="block">
          <span className="mb-1 block text-sm font-semibold">Host</span>
          <input className="input" value={host} onChange={(e) => setHost(e.target.value)} required placeholder="relay.example.com" />
        </label>
        <label className="block">
          <span className="mb-1 block text-sm font-semibold">Port</span>
          <input className="input" type="number" min={1} max={65535} value={port} onChange={(e) => setPort(e.target.value)} />
        </label>
        <label className="block">
          <span className="mb-1 block text-sm font-semibold">Local mount</span>
          <input className="input" value={mount} onChange={(e) => setMount(e.target.value)} />
        </label>
        <div className="sm:col-span-4">
          <button className="btn btn-primary" type="submit" disabled={busy}>
            Add relay
          </button>
        </div>
      </form>

      <ul className="mt-4 space-y-2">
        {relays.map((r) => (
          <li key={r.id} className="rounded-lg border border-edge bg-panel/50 px-3 py-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-sm font-semibold">
                  {r.name}{" "}
                  <span className={r.status === "up" ? "badge badge-ok" : "badge badge-stopped"}>
                    {r.status}
                  </span>
                </div>
                <div className="text-xs text-muted">
                  {r.host}:{r.port}
                  {r.mount} · {r.lastCheckedAt ? `checked ${new Date(r.lastCheckedAt).toLocaleTimeString()}` : "not checked yet"}
                </div>
              </div>
              <div className="flex gap-2">
                <button className="btn btn-ghost !py-1 !text-xs" onClick={() => setOpen(open === r.id ? null : r.id)}>
                  {open === r.id ? "Hide setup" : "Setup"}
                </button>
                <button className="btn btn-ghost !py-1 !text-xs" onClick={() => check(r.id)} disabled={busy}>
                  Check
                </button>
                <button className="btn btn-danger !py-1 !text-xs" onClick={() => remove(r.id)} disabled={busy}>
                  Remove
                </button>
              </div>
            </div>
            {open === r.id ? <pre className="codeblock mt-2 overflow-x-auto text-xs">{r.instructions}</pre> : null}
          </li>
        ))}
        {relays.length === 0 ? <li className="text-sm text-muted">No relay nodes yet.</li> : null}
      </ul>
    </div>
  );
}
