"use client";

import { useState } from "react";
import { Alert, CopyButton } from "@/components/ui";

/**
 * Read-only review of the request queue. It names duplicates, likely spam and
 * tracks already in the library; the Approve and Reject buttons stay in the
 * table below, so the decision and the click remain the owner's.
 */
export function AiRequestReview({ stationId, pendingCount }: { stationId: string; pendingCount: number }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [text, setText] = useState("");

  async function review() {
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/ai/task", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ task: "request_review", stationId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) setError(data.error || "The AI could not review the requests.");
      else setText(String(data.text ?? ""));
    } catch {
      setError("Network error — the requests were not reviewed.");
    }
    setBusy(false);
  }

  return (
    <div className="mt-3">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="btn btn-ghost !py-1 !text-xs"
          disabled={busy || pendingCount === 0}
          onClick={review}
        >
          {busy ? "Reviewing…" : pendingCount === 0 ? "Nothing pending" : "AI review pending requests"}
        </button>
        <span className="text-xs text-muted">
          Suggestions only. Approve or reject in the table — the AI cannot change a status.
        </span>
      </div>
      {error ? (
        <div className="mt-2">
          <Alert>{error}</Alert>
        </div>
      ) : null}
      {text ? (
        <div className="mt-2 rounded-lg border border-edge bg-raised px-3 py-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">
              Review
            </span>
            <CopyButton value={text} />
          </div>
          <p className="mt-1.5 whitespace-pre-wrap text-sm">{text}</p>
        </div>
      ) : null}
    </div>
  );
}
