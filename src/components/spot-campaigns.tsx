"use client";

import { useCallback, useEffect, useState } from "react";
import { Alert } from "@/components/ui";
import { HeadingIcon } from "@/components/heading-icon";

type Spot = {
  id: string;
  title: string;
  kind: string;
  intervalMinutes: number;
  enabled: boolean;
  today: number;
  week: number;
};

type Campaign = {
  id: string;
  spotId: string;
  name: string;
  sponsor: string;
  startsAt: string | null;
  endsAt: string | null;
  maxPerDay: number;
  maxPerWeek: number;
  startMinute: number;
  endMinute: number;
  active: boolean;
  today: number;
  week: number;
};

type Board = { spots: Spot[]; campaigns: Campaign[] };

const MINUTE = (value: number) => `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;

/**
 * Sponsorship campaigns for the AutoDJ's spots (src/lib/spot-campaigns.ts).
 *
 * A spot airs on an interval; a campaign is what makes the airing sellable — a
 * flight window, a daypart, and caps per day and per week. The counts beside each
 * spot are the proof-of-play rows the caps are enforced against, so the number
 * shown here is the number the scheduler obeys.
 */
export function SpotCampaigns({ stationId }: { stationId: string }) {
  const [board, setBoard] = useState<Board | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [spotId, setSpotId] = useState("");
  const [name, setName] = useState("");
  const [sponsor, setSponsor] = useState("");
  const [startsAt, setStartsAt] = useState("");
  const [endsAt, setEndsAt] = useState("");
  const [maxPerDay, setMaxPerDay] = useState("0");
  const [maxPerWeek, setMaxPerWeek] = useState("0");
  const [startMinute, setStartMinute] = useState("0");
  const [endMinute, setEndMinute] = useState("1440");
  const [proof, setProof] = useState<{ spotId: string; count: number; days: number } | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/stations/${stationId}/spot-campaigns`, { cache: "no-store" });
      const data = (await res.json()) as Board & { error?: string };
      if (!res.ok) setError(data.error || "Could not load campaigns.");
      else {
        setBoard(data);
        setSpotId((current) => current || data.spots[0]?.id || "");
      }
    } catch {
      setError("Network error — try again.");
    }
  }, [stationId]);

  useEffect(() => {
    // Deferred a tick so the first fetch is not a synchronous state write inside
    // the effect body (the same pattern the player uses for storage).
    const timer = setTimeout(() => void load(), 0);
    return () => clearTimeout(timer);
  }, [load]);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/stations/${stationId}/spot-campaigns`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          spotId,
          name,
          sponsor,
          startsAt: startsAt || null,
          endsAt: endsAt || null,
          maxPerDay: Number(maxPerDay) || 0,
          maxPerWeek: Number(maxPerWeek) || 0,
          startMinute: Number(startMinute) || 0,
          endMinute: endMinute === "" ? 1440 : Number(endMinute),
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) setError(data.error || "Could not save the campaign.");
      else {
        setName("");
        setSponsor("");
        await load();
      }
    } catch {
      setError("Network error — try again.");
    }
    setBusy(false);
  }

  async function remove(id: string) {
    await fetch(`/api/stations/${stationId}/spot-campaigns?id=${encodeURIComponent(id)}`, { method: "DELETE" });
    await load();
  }

  async function showProof(id: string) {
    const res = await fetch(`/api/stations/${stationId}/spot-campaigns?proof=${encodeURIComponent(id)}&days=30`);
    const data = (await res.json()) as { count?: number; days?: number };
    setProof({ spotId: id, count: data.count ?? 0, days: data.days ?? 30 });
  }

  return (
    <div className="card p-6">
      <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="📣" />Sponsorship campaigns</h2>
      <p className="mt-1 text-sm text-muted">
        A spot airs on its own interval. A campaign adds the terms a sponsor buys: a flight window, a
        daypart, and a cap per day or week. Caps count the same proof-of-play rows shown here. New
        spots live on the <strong>Rotation</strong> tab.
      </p>
      {error ? <Alert kind="error">{error}</Alert> : null}

      {!board || board.spots.length === 0 ? (
        <p className="mt-3 text-sm text-muted">No spots configured yet — add one on the Rotation tab first.</p>
      ) : (
        <>
          <h3 className="mt-5 flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-muted"><HeadingIcon icon="▶️" className="text-sm" />Spots and plays</h3>
          <div className="mt-2 overflow-x-auto">
            <table className="data w-full">
              <thead>
                <tr>
                  <th>Spot</th>
                  <th>Kind</th>
                  <th>Every</th>
                  <th>Today</th>
                  <th>This week</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {board.spots.map((spot) => (
                  <tr key={spot.id}>
                    <td>{spot.title}</td>
                    <td className="text-muted">{spot.kind}</td>
                    <td className="text-muted">{spot.intervalMinutes} min</td>
                    <td className="tabular-nums">{spot.today}</td>
                    <td className="tabular-nums">{spot.week}</td>
                    <td className="text-right">
                      <button type="button" className="btn btn-ghost !py-1 !text-xs" onClick={() => void showProof(spot.id)}>
                        Proof
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {proof ? (
            <p className="mt-2 text-xs text-muted">
              {proof.count} airing{proof.count === 1 ? "" : "s"} in the last {proof.days} days for that spot.
            </p>
          ) : null}

          <h3 className="mt-6 flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-muted"><HeadingIcon icon="📊" className="text-sm" />Campaigns</h3>
          {board.campaigns.length === 0 ? (
            <p className="mt-2 text-sm text-muted">None yet — spots without a campaign keep airing on their interval.</p>
          ) : (
            <div className="mt-2 overflow-x-auto">
              <table className="data w-full">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Sponsor</th>
                    <th>Flight</th>
                    <th>Daypart</th>
                    <th>Caps</th>
                    <th>Plays</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {board.campaigns.map((campaign) => (
                    <tr key={campaign.id}>
                      <td className="font-medium">{campaign.name}</td>
                      <td className="text-muted">{campaign.sponsor || "—"}</td>
                      <td className="text-xs text-muted">
                        {campaign.startsAt ? new Date(campaign.startsAt).toLocaleDateString() : "any"} →{" "}
                        {campaign.endsAt ? new Date(campaign.endsAt).toLocaleDateString() : "any"}
                      </td>
                      <td className="text-xs text-muted">
                        {MINUTE(campaign.startMinute)}–{MINUTE(campaign.endMinute)}
                      </td>
                      <td className="text-xs text-muted">
                        {campaign.maxPerDay || "∞"}/day · {campaign.maxPerWeek || "∞"}/week
                      </td>
                      <td className="text-xs tabular-nums">
                        {campaign.today} today · {campaign.week} week
                      </td>
                      <td className="text-right">
                        <button type="button" className="btn btn-danger !py-1 !text-xs" onClick={() => void remove(campaign.id)}>
                          Remove
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <form onSubmit={create} className="mt-6 grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-sm font-semibold">Spot</span>
              <select className="input" value={spotId} onChange={(e) => setSpotId(e.target.value)} required>
                {board.spots.map((spot) => (
                  <option key={spot.id} value={spot.id}>
                    {spot.title} · every {spot.intervalMinutes} min
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-sm font-semibold">Campaign name</span>
              <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required />
            </label>
            <label className="block">
              <span className="mb-1 block text-sm font-semibold">Sponsor (optional)</span>
              <input className="input" value={sponsor} onChange={(e) => setSponsor(e.target.value)} maxLength={120} />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block">
                <span className="mb-1 block text-sm font-semibold">Starts</span>
                <input className="input" type="date" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} />
              </label>
              <label className="block">
                <span className="mb-1 block text-sm font-semibold">Ends</span>
                <input className="input" type="date" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} />
              </label>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <label className="block">
                <span className="mb-1 block text-sm font-semibold">Max per day (0 = none)</span>
                <input className="input" type="number" min={0} max={1000} value={maxPerDay} onChange={(e) => setMaxPerDay(e.target.value)} />
              </label>
              <label className="block">
                <span className="mb-1 block text-sm font-semibold">Max per week (0 = none)</span>
                <input className="input" type="number" min={0} max={5000} value={maxPerWeek} onChange={(e) => setMaxPerWeek(e.target.value)} />
              </label>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <label className="block">
                <span className="mb-1 block text-sm font-semibold">Daypart start (minutes)</span>
                <input className="input" type="number" min={0} max={1440} value={startMinute} onChange={(e) => setStartMinute(e.target.value)} />
              </label>
              <label className="block">
                <span className="mb-1 block text-sm font-semibold">Daypart end</span>
                <input className="input" type="number" min={0} max={1440} value={endMinute} onChange={(e) => setEndMinute(e.target.value)} />
              </label>
            </div>
            <div className="sm:col-span-2">
              <button type="submit" className="btn btn-primary !py-1.5 !text-sm" disabled={busy}>
                {busy ? "Saving…" : "Add campaign"}
              </button>
            </div>
          </form>
        </>
      )}
    </div>
  );
}
