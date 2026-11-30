"use client";

import { useCallback, useEffect, useState } from "react";
import { HeadingIcon } from "@/components/heading-icon";

/**
 * The shoutbox's owner card: whether there is a box at all, how it moderates,
 * and the shouts waiting for a decision.
 *
 * It lives on the station's Fans tab beside the song request queue because it is
 * the same job — reading what listeners sent before it reaches the public page.
 * The card is only rendered for the station's owner; the API checks that again,
 * because a hidden button is not an authorisation.
 */
type Settings = { enabled: boolean; moderation: "off" | "all"; slowMode: number; username: string };
type Queued = {
  id: string;
  name: string;
  body: string;
  status: string;
  pinned: boolean;
  createdAt: string;
};

export function ChatModeration({ stationId }: { stationId: string }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [queue, setQueue] = useState<Queued[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/stations/${stationId}/chat/moderate`, { cache: "no-store" });
      const data = (await res.json()) as { settings?: Settings; queue?: Queued[]; error?: string };
      if (!res.ok) throw new Error(data.error || "Could not load the shoutbox queue.");
      setSettings(data.settings ?? null);
      setQueue(data.queue ?? []);
      setError("");
    } catch (err) {
      setError((err as Error).message);
    }
  }, [stationId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function save(next: Settings) {
    setBusy(true);
    setError("");
    setSaved("");
    try {
      const res = await fetch(`/api/stations/${stationId}/chat/settings`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(next),
      });
      const data = (await res.json()) as { settings?: Settings; error?: string };
      if (!res.ok) throw new Error(data.error || "Could not save the shoutbox settings.");
      if (data.settings) setSettings(data.settings);
      setSaved("Saved.");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function act(id: string, action: "approve" | "hide" | "delete") {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/stations/${stationId}/chat/moderate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id, action }),
      });
      if (!res.ok) throw new Error(((await res.json()) as { error?: string }).error || "Could not update that shout.");
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card p-6">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="flex items-center gap-2 font-bold">
          <HeadingIcon icon="💬" />
          Shoutbox
        </h2>
        <span className="text-xs text-muted">
          {queue.length === 0 ? "nothing waiting" : `${queue.length} waiting`}
        </span>
      </div>
      <p className="mt-1 text-sm text-muted">
        A public box on the station page. Pre-moderation holds every shout until you approve it; hiding a
        shout keeps it for the record, deleting removes it from the page and keeps the row.
      </p>

      {settings ? (
        <div className="mt-4 space-y-3">
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={settings.enabled}
              onChange={(event) => void save({ ...settings, enabled: event.target.checked })}
              disabled={busy}
            />
            Show the shoutbox on the public page
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={settings.moderation === "all"}
              onChange={(event) =>
                void save({ ...settings, moderation: event.target.checked ? "all" : "off" })
              }
              disabled={busy || !settings.enabled}
            />
            Read every shout before it appears
          </label>
          <div className="flex flex-wrap items-end gap-3">
            <label className="text-sm">
              Slow mode (seconds between a visitor&apos;s shouts)
              <input
                className="input mt-1 w-24"
                type="number"
                min={0}
                max={300}
                value={settings.slowMode}
                onChange={(event) => setSettings({ ...settings, slowMode: Number(event.target.value) })}
                onBlur={() => void save(settings)}
                disabled={busy || !settings.enabled}
              />
            </label>
            <label className="text-sm">
              The station posts as
              <input
                className="input mt-1"
                value={settings.username}
                placeholder="station name"
                maxLength={60}
                onChange={(event) => setSettings({ ...settings, username: event.target.value })}
                onBlur={() => void save(settings)}
                disabled={busy || !settings.enabled}
              />
            </label>
          </div>
        </div>
      ) : (
        <p className="mt-4 text-sm text-muted">Loading the shoutbox settings…</p>
      )}

      {queue.length > 0 ? (
        <ul className="mt-5 space-y-2">
          {queue.map((row) => (
            <li key={row.id} className="rounded-lg border border-edge bg-raised p-3">
              <div className="flex flex-wrap items-baseline gap-2">
                <span className="text-xs font-semibold">{row.name}</span>
                <span className="badge">{row.status}</span>
                <span className="ml-auto text-[11px] text-muted">
                  {new Date(row.createdAt).toLocaleString()}
                </span>
              </div>
              <p className="mt-1 break-words text-sm">{row.body}</p>
              <div className="mt-2 flex gap-3 text-xs text-muted">
                <button type="button" className="underline hover:text-foreground" disabled={busy} onClick={() => void act(row.id, "approve")}>
                  Approve
                </button>
                <button type="button" className="underline hover:text-foreground" disabled={busy} onClick={() => void act(row.id, "hide")}>
                  Hide
                </button>
                <button type="button" className="underline hover:text-foreground" disabled={busy} onClick={() => void act(row.id, "delete")}>
                  Delete
                </button>
              </div>
            </li>
          ))}
        </ul>
      ) : null}

      {saved ? <p className="mt-3 text-xs text-muted">{saved}</p> : null}
      {error ? <p className="mt-3 text-xs text-[#ff8a80]">{error}</p> : null}
    </div>
  );
}
