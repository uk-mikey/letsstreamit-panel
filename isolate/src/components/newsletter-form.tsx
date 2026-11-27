"use client";

import { useState } from "react";

type Props = {
  stationId: string;
  stationName: string;
  /** Copy tuned to the station, e.g. "Get the schedule and the week's top tracks". */
  blurb?: string;
};

/**
 * Newsletter signup (feature 8) — the listener-facing half.
 *
 * Posts to /api/newsletter, which talks to beehiiv or Buttondown. The panel
 * never stores the address beyond an audit row, and unsubscribe always lives
 * with the newsletter platform.
 */
export function NewsletterForm({ stationId, stationName, blurb }: Props) {
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"idle" | "busy" | "ok" | "error">("idle");
  const [message, setMessage] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setState("busy");
    setMessage(null);
    try {
      const res = await fetch("/api/newsletter", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, stationId }),
      });
      const data = (await res.json()) as { message?: string; error?: string };
      if (!res.ok) {
        setState("error");
        setMessage(data.error || "Could not subscribe that address.");
        return;
      }
      setState("ok");
      setMessage(data.message || "You're on the list.");
      setEmail("");
    } catch {
      setState("error");
      setMessage("Network error — please try again.");
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-2 sm:flex-row sm:items-center">
      <input
        className="input flex-1"
        type="email"
        required
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        placeholder={`you@example.com`}
        aria-label={`Join the ${stationName} newsletter`}
        disabled={state === "busy"}
      />
      <button className="btn btn-primary" disabled={state === "busy"}>
        {state === "busy" ? "Joining…" : "Join the list"}
      </button>
      {message ? (
        <p className={`text-xs sm:ml-2 ${state === "ok" ? "text-[var(--on-air,#3ecf8e)]" : "text-[#ff8a80]"}`}>
          {message}
        </p>
      ) : (
        blurb ? <p className="text-xs text-muted sm:ml-2">{blurb}</p> : null
      )}
    </form>
  );
}
