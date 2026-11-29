"use client";

import { useEffect, useState } from "react";
import { Alert } from "@/components/ui";
import { ListenerTrackTools } from "./listener-track-tools";

type NowPlaying = {
  title: string | null;
  listeners: number | null;
  online: boolean;
  /** False when the engine is up but nothing is publishing to the mount. */
  sourceConnected?: boolean | null;
};

/**
 * Live now-playing ticker for the public page. Polls the open now-playing
 * endpoint (F20) every 15s so the page stays current without a page reload.
 */
export function NowPlayingTicker({
  stationId,
  initial,
  accent,
}: {
  stationId: string;
  initial: NowPlaying;
  accent: string;
}) {
  const [np, setNp] = useState<NowPlaying>(initial);

  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const r = await fetch(`/api/v1/stations/${stationId}`, { cache: "no-store" });
        if (!r.ok) return;
        const d = (await r.json()) as { nowplaying?: NowPlaying };
        if (alive && d.nowplaying) setNp(d.nowplaying);
      } catch {
        /* offline poll — keep last known state */
      }
    };
    const timer = setInterval(tick, 15000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [stationId]);

  // The engine answering is not the same as the station broadcasting: with
  // nothing connected to the mount the stream is silent, and a listener should
  // be told that rather than shown an empty "On air".
  const publishing = np.online && np.sourceConnected !== false;

  return (
    <div
      className="card border-l-4 p-6"
      style={{ borderLeftColor: publishing ? accent || "var(--color-ember)" : "var(--color-muted)" }}
    >
      <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted">
        <span className="onair-dot" style={{ background: publishing ? accent || "var(--color-ember)" : "var(--color-muted)" }} />
        {publishing ? "On air" : "Off air"}
        {np.listeners != null ? <span className="ml-1 normal-case">· {np.listeners} listening</span> : null}
      </div>
      <div className="mt-2 break-words text-2xl font-extrabold leading-tight sm:text-3xl">
        {np.title ||
          (publishing
            ? "On air — waiting for the next track"
            : np.online
              ? "Silent — nothing is being broadcast right now"
              : "Off air — start the station to hear what's next")}
      </div>
      {np.title ? <ListenerTrackTools stationId={stationId} title={np.title.includes(" - ") ? np.title.split(" - ").slice(1).join(" - ") : np.title} artist={np.title.includes(" - ") ? np.title.split(" - ")[0] : ""} share /> : null}
    </div>
  );
}

/** Public song request form (F11) — posts to the open requests API. */
export function RequestForm({ stationId }: { stationId: string }) {
  const [track, setTrack] = useState("");
  const [who, setWho] = useState("");
  const [note, setNote] = useState("");
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const r = await fetch(`/api/stations/${stationId}/requests`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ track, requestedBy: who, note }),
      });
      const d = (await r.json()) as {
        error?: string;
        queue?: { waiting?: number; etaMinutes?: number | null };
      };
      if (!r.ok) setMsg({ kind: "err", text: d.error || "Could not send your request." });
      else {
        // The queue-numbered answer is the honest one: it is an estimate from
        // the station's own average track length, and approval still comes first.
        const waiting = d.queue?.waiting ?? 0;
        const eta = d.queue?.etaMinutes ?? null;
        setMsg({
          kind: "ok",
          text:
            waiting > 0
              ? `Request sent — ${waiting} approved request${waiting === 1 ? "" : "s"} ahead${
                  eta ? `, about ${eta} min once approved` : ""
                }.`
              : "Request sent — nothing else is waiting, so it should come up soon after approval.",
        });
        setTrack("");
        setNote("");
      }
    } catch {
      setMsg({ kind: "err", text: "Network error — try again." });
    }
    setBusy(false);
  }

  return (
    <form onSubmit={submit} className="card space-y-3 p-6">
      <div>
        <h2 className="font-bold">Request a song</h2>
        <p className="mt-1 text-sm text-muted">Ask the DJ for a track — approved requests play next.</p>
      </div>
      {msg ? <Alert kind={msg.kind === "ok" ? "ok" : undefined}>{msg.text}</Alert> : null}
      <label className="block">
        <span className="mb-1 block text-sm font-semibold">Track — artist and title</span>
        <input
          className="input"
          value={track}
          onChange={(e) => setTrack(e.target.value)}
          placeholder="Daft Punk — One More Time"
          maxLength={120}
          required
        />
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1 block text-sm font-semibold">Your name (optional)</span>
          <input
            className="input"
            value={who}
            onChange={(e) => setWho(e.target.value)}
            placeholder="Anonymous"
            maxLength={60}
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-sm font-semibold">Message for the DJ (optional)</span>
          <input
            className="input"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="For my morning commute!"
            maxLength={200}
          />
        </label>
      </div>
      <button className="btn btn-primary" type="submit" disabled={busy}>
        {busy ? "Sending…" : "Send request"}
      </button>
    </form>
  );
}

/**
 * Public tip form (F14) — starts a Stripe Checkout session through the open
 * tips API and hands the supporter to Stripe. Shows a graceful note when the
 * server has no Stripe keys yet.
 */
export function TipForm({
  stationId,
  stationName,
  configured,
}: {
  stationId: string;
  stationName: string;
  configured: boolean;
}) {
  const PRESETS = [3, 5, 10, 20];
  const [amount, setAmount] = useState(5);
  const [custom, setCustom] = useState("");
  const [name, setName] = useState("");
  const [message, setMessage] = useState("");
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  if (!configured) {
    return (
      <div className="card p-6">
        <h2 className="font-bold">Support {stationName}</h2>
        <p className="mt-2 text-sm text-muted">
          Tips are not enabled on this server yet — the operator can switch them on any time.
        </p>
      </div>
    );
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    const dollars = custom !== "" ? Number(custom) : amount;
    const amountCents = Math.round(dollars * 100);
    try {
      const r = await fetch(`/api/stations/${stationId}/tips`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amountCents, supporterName: name, message }),
      });
      const d = (await r.json()) as { url?: string; error?: string };
      if (!r.ok || !d.url) setMsg({ kind: "err", text: d.error || "Could not start checkout." });
      else window.location.assign(d.url);
    } catch {
      setMsg({ kind: "err", text: "Network error — try again." });
    }
    setBusy(false);
  }

  return (
    <form onSubmit={submit} className="card space-y-3 p-6">
      <div>
        <h2 className="font-bold">Support {stationName}</h2>
        <p className="mt-1 text-sm text-muted">Buy the DJ a coffee — tips go straight to the station.</p>
      </div>
      {msg ? <Alert kind={msg.kind === "ok" ? "ok" : undefined}>{msg.text}</Alert> : null}
      <div className="flex flex-wrap gap-2">
        {PRESETS.map((p) => (
          <button
            key={p}
            type="button"
            onClick={() => {
              setAmount(p);
              setCustom("");
            }}
            className={`btn ${custom === "" && amount === p ? "btn-primary" : "btn-ghost"} !px-4`}
            aria-pressed={custom === "" && amount === p}
          >
            ${p}
          </button>
        ))}
        <input
          className="input !w-28"
          type="number"
          min={0.5}
          max={10000}
          step="0.01"
          placeholder="Custom"
          value={custom}
          onChange={(e) => setCustom(e.target.value)}
          aria-label="Custom amount in dollars"
        />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1 block text-sm font-semibold">Your name (optional)</span>
          <input
            className="input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Anonymous"
            maxLength={80}
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-sm font-semibold">Message (optional)</span>
          <input
            className="input"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="Keep spinning!"
            maxLength={300}
          />
        </label>
      </div>
      <button className="btn btn-primary" type="submit" disabled={busy}>
        {busy ? "Opening checkout…" : `Tip $${custom !== "" ? Number(custom || 0).toFixed(2) : amount.toFixed(2)}`}
      </button>
    </form>
  );
}
