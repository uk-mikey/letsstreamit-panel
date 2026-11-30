"use client";

import { useCallback, useEffect, useState } from "react";
import { Alert } from "@/components/ui";
import { HeadingIcon } from "@/components/heading-icon";

type Source = { id: string; name: string; slug: string | null; status: string; kind: string };
type Payload = {
  status: { active: boolean; sourceId: string | null; startedAt: string | null };
  sources: Source[];
  targetAutodj: boolean;
};

/**
 * Simulcast (src/lib/simulcast.ts): carry another station on this account over
 * this one's mount — the same live show, with this station's own tune-in links
 * and spots around it. The AutoDJ has to be stopped first; the card says so and
 * the API refuses otherwise.
 */
export function SimulcastCard({ stationId }: { stationId: string }) {
  const [data, setData] = useState<Payload | null>(null);
  const [sourceId, setSourceId] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/stations/${stationId}/simulcast`, { cache: "no-store" });
      const body = (await res.json()) as Payload & { error?: string };
      if (!res.ok) setError(body.error || "Could not load simulcast state.");
      else {
        setData(body);
        setSourceId((current) => current || body.status.sourceId || body.sources[0]?.id || "");
      }
    } catch {
      setError("Network error — try again.");
    }
  }, [stationId]);

  useEffect(() => {
    const timer = setTimeout(() => void load(), 0);
    return () => clearTimeout(timer);
  }, [load]);

  async function start() {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/stations/${stationId}/simulcast`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sourceId }),
      });
      const body = (await res.json()) as { error?: string };
      if (!res.ok) setError(body.error || "Could not start the relay.");
      await load();
    } catch {
      setError("Network error — try again.");
    }
    setBusy(false);
  }

  async function stop() {
    setBusy(true);
    await fetch(`/api/stations/${stationId}/simulcast`, { method: "DELETE" }).catch(() => {});
    await load();
    setBusy(false);
  }

  const active = data?.status.active ?? false;
  const activeSource = data?.sources.find((source) => source.id === data?.status.sourceId);

  return (
    <div className="card p-6">
      <h2 className="flex items-center gap-2 font-bold">
        <HeadingIcon icon="🛰️" />
        Simulcast a network show
      </h2>
      <p className="mt-1 text-sm text-muted">
        Carry another station on this account through this station&rsquo;s own mount, so its tune-in
        links, apps and sponsor spots keep working. The AutoDJ must be stopped first — two sources
        cannot publish to one mount. A relay lives in the panel process: if the panel restarts,
        press start again.
      </p>
      {error ? <Alert kind="error">{error}</Alert> : null}
      {!data ? (
        <p className="mt-3 text-sm text-muted">Loading…</p>
      ) : data.sources.length === 0 ? (
        <p className="mt-3 text-sm text-muted">No other stations on this account to carry.</p>
      ) : active ? (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <span className="badge badge-live">relaying {activeSource?.name ?? "another station"}</span>
          {data.status.startedAt ? (
            <span className="text-xs text-muted">since {new Date(data.status.startedAt).toLocaleTimeString()}</span>
          ) : null}
          <button type="button" className="btn btn-danger !py-1.5 !text-sm" disabled={busy} onClick={() => void stop()}>
            Stop simulcast
          </button>
        </div>
      ) : (
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <label className="block min-w-[220px]">
            <span className="mb-1 block text-sm font-semibold">Carry</span>
            <select className="input" value={sourceId} onChange={(e) => setSourceId(e.target.value)}>
              {data.sources.map((source) => (
                <option key={source.id} value={source.id}>
                  {source.name} · {source.status}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="btn btn-primary !py-1.5 !text-sm" disabled={busy || !sourceId} onClick={() => void start()}>
            {busy ? "Starting…" : "Start simulcast"}
          </button>
          {data.targetAutodj ? (
            <span className="text-xs text-muted">Stop this station&rsquo;s AutoDJ first.</span>
          ) : null}
        </div>
      )}
    </div>
  );
}
