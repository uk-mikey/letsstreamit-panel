"use client";

import Link from "next/link";
import { useState } from "react";
import { Alert } from "@/components/ui";

type NetworkRow = {
  stationId: string;
  stationName: string;
  stationSlug: string | null;
  trackKey: string;
  title: string;
  artist: string;
  count: number;
};

type BusyRow = {
  stationId: string;
  name: string;
  slug: string | null;
  hypes: number;
  listeners: number;
};

export type AdminHypeData = {
  windowDays: number;
  windows: readonly { key: string; label: string; days: number }[];
  totals: { hypes: number; listeners: number; stations: number };
  /** Writes the per-listener rate limit refused inside the same window. */
  blocked: { blocked: number; listeners: number };
  top: NetworkRow[];
  stations: BusyRow[];
};

/**
 * Panel-wide listener hype for Admin → System overview.
 *
 * Answers the question an operator actually has about listener reaction —
 * "which stations and which songs are landing, and is anyone gaming it" — and
 * carries the one moderation action that exists for it: clearing a station's
 * board when a chart has been stuffed (traded accounts, a voting ring).
 *
 * Seeded with the server's numbers for the default window and refetched only on
 * demand, so the overview costs nothing until an admin changes the window or
 * clears a board. Clearing is two-step (Clear → Confirm) so a mis-click cannot
 * wipe a chart.
 */
export function AdminHype({ initial }: { initial: AdminHypeData }) {
  const [data, setData] = useState<AdminHypeData>(initial);
  const [note, setNote] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [purging, setPurging] = useState<string | null>(null);

  async function load(windowDays: number) {
    try {
      const r = await fetch(`/api/admin/reactions?days=${windowDays}`, { cache: "no-store" });
      if (!r.ok) return;
      setData((await r.json()) as AdminHypeData);
    } catch {
      /* keep the last known numbers */
    }
  }

  function pick(windowDays: number) {
    setNote(null);
    void load(windowDays);
  }

  async function purge(stationId: string, name: string) {
    setPurging(stationId);
    setNote(null);
    try {
      const r = await fetch(`/api/admin/reactions?stationId=${encodeURIComponent(stationId)}`, {
        method: "DELETE",
      });
      const d = (await r.json()) as { removed?: number; error?: string };
      if (!r.ok) {
        setNote({ kind: "err", text: d.error || "Could not clear that board." });
      } else {
        const removed = d.removed ?? 0;
        setNote({
          kind: "ok",
          text: `Cleared ${removed} ${removed === 1 ? "hype" : "hypes"} from ${name}.`,
        });
        await load(data.windowDays);
      }
    } catch {
      setNote({ kind: "err", text: "Network error — try again." });
    }
    setConfirmId(null);
    setPurging(null);
  }

  const { windows, totals, blocked, top, stations, windowDays } = data;

  return (
    <div className="space-y-4 scroll-mt-20" id="hype">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-xl font-bold tracking-tight">
            <span aria-hidden className="text-lg leading-none">🔥</span>
            Listener hype
          </h2>
          <p className="mt-1 text-sm text-muted">
            What listeners marked on air, per station. One hype per listener per track.
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {windows.map((w) => (
            <button
              key={w.key}
              type="button"
              onClick={() => pick(w.days)}
              aria-pressed={windowDays === w.days}
              className={`btn !py-1.5 !text-xs ${windowDays === w.days ? "btn-primary" : "btn-ghost"}`}
            >
              {w.label}
            </button>
          ))}
        </div>
      </div>

      {note ? <Alert kind={note.kind === "ok" ? "ok" : undefined}>{note.text}</Alert> : null}

      {blocked.listeners > 0 ? (
        <p className="text-xs text-muted">
          {blocked.listeners} {blocked.listeners === 1 ? "listener has" : "listeners have"} hit the
          per-listener hype rate limit in this window (refusals are recorded once a minute each,
          so read the listener count rather than a tally).
        </p>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-3">
        {[
          { icon: "🔥", label: "Hypes cast", value: totals.hypes },
          { icon: "🎧", label: "Listeners", value: totals.listeners },
          { icon: "📡", label: "Stations reached", value: totals.stations },
        ].map((tile) => (
          <div key={tile.label} className="card p-5">
            <div className="flex items-center gap-2">
              <span
                aria-hidden
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-edge bg-raised text-sm leading-none"
              >
                {tile.icon}
              </span>
              <div className="text-xs font-semibold uppercase tracking-wide text-muted">
                {tile.label}
              </div>
            </div>
            <div className="mt-1.5 text-2xl font-bold tabular-nums">{tile.value}</div>
          </div>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
        <div className="card p-6">
          <h3 className="flex items-center gap-2 font-bold">
            <span aria-hidden className="text-base leading-none">🏆</span>
            Most hyped tracks
          </h3>
          <div className="mt-4 overflow-x-auto">
            <table className="data w-full">
              <thead>
                <tr>
                  <th>Track</th>
                  <th>Station</th>
                  <th className="text-right">Hypes</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {top.map((row) => (
                  <tr key={`${row.stationId}-${row.trackKey}`}>
                    <td>
                      <div className="font-semibold">{row.title}</div>
                      {row.artist ? <div className="text-sm text-muted">{row.artist}</div> : null}
                    </td>
                    <td>
                      <Link
                        href={`/dashboard/stations/${row.stationId}`}
                        className="underline hover:text-foreground"
                      >
                        {row.stationName}
                      </Link>
                    </td>
                    <td className="text-right tabular-nums">{row.count}</td>
                    <td>
                      <div className="flex justify-end">
                        {confirmId === row.stationId ? (
                          <button
                            type="button"
                            className="btn btn-danger !py-1 !text-xs"
                            disabled={purging === row.stationId}
                            onClick={() => void purge(row.stationId, row.stationName)}
                          >
                            {purging === row.stationId ? "Clearing…" : "Confirm clear"}
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-ghost !py-1 !text-xs"
                            onClick={() => setConfirmId(row.stationId)}
                            title={`Clear every hype on ${row.stationName}`}
                          >
                            Clear
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
                {top.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="text-muted">
                      No hypes in this window yet.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </div>

        <div className="card p-6">
          <h3 className="flex items-center gap-2 font-bold">
            <span aria-hidden className="text-base leading-none">📊</span>
            Most engaged stations
          </h3>
          <ol className="mt-3 space-y-2">
            {stations.map((row) => (
              <li
                key={row.stationId}
                className="flex items-baseline justify-between gap-3 border-b border-edge/60 pb-2 last:border-0"
              >
                <Link
                  href={`/dashboard/stations/${row.stationId}`}
                  className="min-w-0 truncate font-semibold hover:text-foreground"
                >
                  {row.name}
                </Link>
                <span className="shrink-0 text-xs text-muted">
                  {row.hypes} hypes · {row.listeners} listeners
                </span>
              </li>
            ))}
            {stations.length === 0 ? (
              <li className="text-sm text-muted">Nobody has hyped a track yet.</li>
            ) : null}
          </ol>
        </div>
      </div>
    </div>
  );
}
