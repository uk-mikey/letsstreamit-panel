"use client";

import Link from "next/link";
import { useState } from "react";

/**
 * "Save for later" on a public episode (src/lib/listen-later.ts).
 *
 * Saving needs an account, so a signed-out visitor is sent to sign in with a
 * return path rather than shown a button that fails. A failure from the API is
 * printed — a queue that silently did not save is worse than an error.
 */
export function ListenLaterButton({
  stationId,
  kind,
  refId,
  title,
  subtitle,
  href,
  offlineUrl,
  saved,
  signedIn,
}: {
  stationId: string | null;
  kind: "episode" | "recording" | "track";
  refId: string;
  title: string;
  subtitle: string;
  href: string;
  offlineUrl?: string | null;
  saved: boolean;
  signedIn: boolean;
}) {
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">(saved ? "saved" : "idle");
  const [error, setError] = useState("");

  if (!signedIn) {
    return (
      <Link className="btn btn-ghost !py-1 !text-xs" href={`/auth/sign-in?next=${encodeURIComponent(href)}`}>
        Save for later
      </Link>
    );
  }

  async function save() {
    setState("saving");
    setError("");
    try {
      const res = await fetch("/api/listen-later", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stationId, kind, refId, title, subtitle, href, offlineUrl: offlineUrl ?? null }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        setError(data.error || "Could not save that.");
        setState("error");
        return;
      }
      setState("saved");
    } catch {
      setError("The panel could not be reached.");
      setState("error");
    }
  }

  if (state === "saved") {
    return (
      <span className="inline-flex items-center gap-2">
        <span className="badge badge-ok">Saved</span>
        <Link className="text-xs text-muted underline" href="/dashboard/listen-later">
          Open queue
        </Link>
      </span>
    );
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button className="btn btn-ghost !py-1 !text-xs" type="button" onClick={() => void save()} disabled={state === "saving"}>
        {state === "saving" ? "Saving…" : "Save for later"}
      </button>
      {error ? (
        <span role="alert" className="text-xs text-red-400">
          {error}
        </span>
      ) : null}
    </span>
  );
}
