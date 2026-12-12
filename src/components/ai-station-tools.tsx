"use client";

import { useState } from "react";
import { Alert, CopyButton } from "@/components/ui";
import { HeadingIcon } from "@/components/heading-icon";

type Props = {
  stationId: string;
  hasError: boolean;
  shows: { id: string; title: string }[];
};

type Result = { text: string };

/**
 * The station's AI tools: explain an error, sum up listeners, draft show notes
 * and write station copy. Every result is text the owner can copy. Nothing is
 * saved, sent or published — an AI-written tagline still has to be pasted and
 * saved by a person.
 */
export function AiStationTools({ stationId, hasError, shows }: Props) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [results, setResults] = useState<Record<string, Result>>({});
  const [showId, setShowId] = useState(shows[0]?.id ?? "");

  async function ask(key: string, task: string, extra: Record<string, string> = {}) {
    setBusy(key);
    setError("");
    try {
      const res = await fetch("/api/ai/task", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ task, stationId, ...extra }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || "The AI could not answer.");
      } else {
        setResults((prev) => ({ ...prev, [key]: { text: String(data.text ?? "") } }));
      }
    } catch {
      setError("Network error — the AI could not answer.");
    }
    setBusy(null);
  }

  function result(key: string, label: string) {
    const value = results[key];
    if (!value) return null;
    return (
      <div key={key} className="mt-3 rounded-lg border border-edge bg-raised px-3 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">{label}</span>
          <CopyButton value={value.text} />
        </div>
        <p className="mt-1.5 whitespace-pre-wrap text-sm">{value.text}</p>
      </div>
    );
  }

  return (
    <section className="card p-6">
      <h2 className="flex items-center gap-2 font-bold">
        <HeadingIcon icon="✨" /> AI tools
      </h2>
      <p className="mt-1 text-sm text-muted">
        Read-only drafts from your own AI key. Nothing is saved or published — copy what you want.
      </p>

      {error ? (
        <div className="mt-4 space-y-2">
          <Alert>{error}</Alert>
          <a href="/dashboard/ai" className="text-xs text-ember underline">
            Add or check your AI key →
          </a>
        </div>
      ) : null}

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <div className="rounded-lg border border-edge p-4">
          <h3 className="text-sm font-semibold">Health &amp; listeners</h3>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              className="btn btn-ghost !py-1.5 !text-xs"
              disabled={busy !== null || !hasError}
              title={hasError ? "Explain the last recorded error" : "No error is recorded"}
              onClick={() => ask("error", "explain_error")}
            >
              {busy === "error" ? "Checking…" : "Explain last error"}
            </button>
            <button
              type="button"
              className="btn btn-ghost !py-1.5 !text-xs"
              disabled={busy !== null}
              onClick={() => ask("listeners", "listener_summary")}
            >
              {busy === "listeners" ? "Reading…" : "Listener summary"}
            </button>
          </div>
          {result("error", "Last error")}
          {result("listeners", "Listener summary")}
        </div>

        <div className="rounded-lg border border-edge p-4">
          <h3 className="text-sm font-semibold">Show notes</h3>
          {shows.length === 0 ? (
            <p className="mt-2 text-xs text-muted">
              Add a show on the Schedule tab first, then draft its notes here.
            </p>
          ) : (
            <>
              <select
                className="input mt-2 !py-1.5 text-sm"
                value={showId}
                onChange={(e) => setShowId(e.target.value)}
              >
                {shows.map((show) => (
                  <option key={show.id} value={show.id}>
                    {show.title}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="btn btn-ghost mt-2 !py-1.5 !text-xs"
                disabled={busy !== null || !showId}
                onClick={() => ask("notes", "show_notes", { showId })}
              >
                {busy === "notes" ? "Writing…" : "Draft show notes"}
              </button>
              {result("notes", "Show notes draft")}
            </>
          )}
        </div>

        <div className="rounded-lg border border-edge p-4">
          <h3 className="text-sm font-semibold">Station copy</h3>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              className="btn btn-ghost !py-1.5 !text-xs"
              disabled={busy !== null}
              onClick={() => ask("tagline", "station_copy", { kind: "tagline" })}
            >
              {busy === "tagline" ? "Writing…" : "Tagline"}
            </button>
            <button
              type="button"
              className="btn btn-ghost !py-1.5 !text-xs"
              disabled={busy !== null}
              onClick={() => ask("about", "station_copy", { kind: "about" })}
            >
              {busy === "about" ? "Writing…" : "About text"}
            </button>
            <button
              type="button"
              className="btn btn-ghost !py-1.5 !text-xs"
              disabled={busy !== null}
              onClick={() => ask("social", "station_copy", { kind: "social" })}
            >
              {busy === "social" ? "Writing…" : "Social post"}
            </button>
          </div>
          {result("tagline", "Tagline")}
          {result("about", "About text")}
          {result("social", "Social post")}
        </div>
      </div>
    </section>
  );
}
