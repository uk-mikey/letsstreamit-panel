"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";

/**
 * The listener shoutbox on a station's public page.
 *
 * One box, one line per shout, and a poll every twenty seconds: the page is
 * public, so this has to work for a signed-out visitor on a phone as well as for
 * the owner. The server decides everything that matters (is the box open, does a
 * shout wait for approval, how slow a visitor must go) — this component only
 * shows the answer it is given, which is why a pending shout is reported as
 * waiting instead of being optimistically painted into the list.
 */
type Shout = {
  id: string;
  name: string;
  body: string;
  pinned: boolean;
  createdAt: string;
};

export type ShoutboxPayload = {
  enabled: boolean;
  moderation: "off" | "all";
  slowMode: number;
  canManage?: boolean;
  signedIn?: boolean;
  messages: Shout[];
};

const POLL_MS = 20_000;

export function Shoutbox({ stationId, initial }: { stationId: string; initial: ShoutboxPayload }) {
  const [data, setData] = useState<ShoutboxPayload>(initial);
  const [name, setName] = useState("");
  const [body, setBody] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch(`/api/stations/${stationId}/chat`, { cache: "no-store" });
      const next = (await res.json()) as ShoutboxPayload;
      if (res.ok && alive.current && Array.isArray(next.messages)) setData(next);
    } catch {
      /* the next poll tries again; a lost poll is not worth an error banner */
    }
  }, [stationId]);

  useEffect(() => {
    alive.current = true;
    const timer = window.setInterval(() => void refresh(), POLL_MS);
    return () => {
      alive.current = false;
      window.clearInterval(timer);
    };
  }, [refresh]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch(`/api/stations/${stationId}/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ body, name }),
      });
      const next = (await res.json()) as { pending?: boolean; notice?: string; message?: Shout; error?: string };
      if (!res.ok) throw new Error(next.error || "The shout could not be sent.");
      setBody("");
      if (next.pending) setNotice(next.notice || "Waiting for the station to read it.");
      else if (next.message) setData((old) => ({ ...old, messages: [...old.messages, next.message!].slice(-60) }));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function act(id: string, action: "hide" | "pin" | "unpin") {
    try {
      const res = await fetch(`/api/stations/${stationId}/chat/moderate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id, action }),
      });
      if (!res.ok) throw new Error(((await res.json()) as { error?: string }).error || "Could not update that shout.");
      await refresh();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  if (!data.enabled) return null;

  return (
    <div className="mt-6 w-full rounded-2xl border border-edge bg-panel/70 p-5 text-left backdrop-blur-md">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-sm font-bold uppercase tracking-wider text-muted">Shoutbox</h2>
        <span className="text-[11px] uppercase tracking-wider text-muted">
          {data.moderation === "all" ? "read before it appears" : "as it arrives"}
        </span>
      </div>

      <ul className="mt-3 space-y-2">
        {data.messages.length === 0 ? (
          <li className="text-sm text-muted">Nobody has shouted yet — say hello.</li>
        ) : null}
        {data.messages.map((shout) => (
          <li key={shout.id} className="rounded-lg border border-edge bg-panel/60 px-3 py-2">
            <div className="flex items-baseline gap-2">
              <span className="text-xs font-semibold text-foreground">{shout.name}</span>
              {shout.pinned ? (
                <span className="text-[10px] uppercase tracking-wider text-muted">pinned</span>
              ) : null}
              <span className="ml-auto text-[11px] text-muted">
                {new Date(shout.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
              </span>
            </div>
            <p className="mt-1 break-words text-sm text-foreground">{shout.body}</p>
            {data.canManage ? (
              <div className="mt-1 flex gap-3 text-[11px] text-muted">
                <button type="button" className="underline hover:text-foreground" onClick={() => void act(shout.id, shout.pinned ? "unpin" : "pin")}>
                  {shout.pinned ? "Unpin" : "Pin"}
                </button>
                <button type="button" className="underline hover:text-foreground" onClick={() => void act(shout.id, "hide")}>
                  Hide
                </button>
              </div>
            ) : null}
          </li>
        ))}
      </ul>

      <form className="mt-4 space-y-2" onSubmit={submit}>
        {!data.signedIn ? (
          <input
            className="input w-full"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Your name (optional)"
            maxLength={40}
            aria-label="Your name"
          />
        ) : null}
        <div className="flex gap-2">
          <input
            className="input flex-1"
            value={body}
            onChange={(event) => setBody(event.target.value)}
            placeholder="Say something to the station…"
            maxLength={280}
            aria-label="Your shout"
          />
          <button className="btn btn-primary" type="submit" disabled={busy || !body.trim()}>
            {busy ? "Sending…" : "Shout"}
          </button>
        </div>
        <p className="text-[11px] text-muted">
          {body.length}/280
          {data.slowMode > 0 ? ` · one shout every ${data.slowMode}s` : ""}
        </p>
      </form>
      {notice ? <p className="mt-2 text-xs text-muted">{notice}</p> : null}
      {error ? <p className="mt-2 text-xs text-[#ff8a80]">{error}</p> : null}
    </div>
  );
}
