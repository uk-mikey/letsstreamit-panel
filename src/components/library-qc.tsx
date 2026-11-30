"use client";

import { useState } from "react";
import type { QcIssue, QcSummary } from "@/lib/library-qc";
import { Alert } from "@/components/ui";
import { HeadingIcon } from "@/components/heading-icon";

const ISSUE_LABELS: Record<QcIssue, string> = {
  "no-title": "No title tag",
  "no-artist": "No artist tag",
  "lead-silence": "Silence at the start",
  "tail-silence": "Silence at the end",
  quiet: "Quiet master",
  clipped: "Clipping risk",
  duplicate: "Duplicate file",
  unreadable: "Unreadable",
};

/**
 * Library QC (src/lib/library-qc.ts): check the files, not the stream.
 *
 * Scanning happens in bounded batches so a request never runs for minutes; the
 * button keeps calling until the server says nothing is left. Findings are shown
 * as counts per issue and the worst tracks, with the measurement that triggered
 * each one — the operator decides what to fix.
 */
export function LibraryQc({
  stationId,
  initialSummary,
  available,
}: {
  stationId: string;
  initialSummary: QcSummary;
  available: boolean;
}) {
  const [summary, setSummary] = useState(initialSummary);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");

  async function scan() {
    setError("");
    setBusy(true);
    let checked = 0;
    try {
      for (let batch = 0; batch < 40; batch += 1) {
        const res = await fetch(`/api/stations/${stationId}/media/qc`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ limit: 10 }),
        });
        const data = (await res.json()) as {
          error?: string;
          checked?: number;
          remaining?: number;
          summary?: QcSummary;
        };
        if (!res.ok) {
          setError(data.error || "The scan stopped.");
          break;
        }
        checked += data.checked ?? 0;
        if (data.summary) setSummary(data.summary);
        setProgress(`${checked} checked · ${data.remaining ?? 0} to go`);
        if (!data.checked || (data.remaining ?? 0) <= 0) break;
      }
      setProgress((current) => (current ? `${current} — done` : "nothing to check"));
    } catch {
      setError("The panel could not be reached.");
    } finally {
      setBusy(false);
    }
  }

  const totalIssues = Object.values(summary.counts).reduce((sum, n) => sum + n, 0);

  return (
    <div className="card p-6">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-2 font-bold">
            <HeadingIcon icon="🩺" />
            Library health check
          </h2>
          <p className="mt-1 max-w-2xl text-sm text-muted">
            Looks at the audio files themselves — dead air at the edges, quiet masters, clipping,
            duplicates and missing tags — and never changes them. Scanned {summary.scanned} of{" "}
            {summary.total} tracks.
          </p>
        </div>
        <button className="btn btn-primary !py-1.5 !text-xs" type="button" onClick={() => void scan()} disabled={busy || !available}>
          {busy ? "Checking…" : "Check the library"}
        </button>
      </div>

      {!available ? (
        <p className="mt-3 text-sm text-muted">
          ffmpeg is not installed on this server, so the files cannot be analysed. The stream still
          works; install ffmpeg and this card starts reporting.
        </p>
      ) : null}
      {error ? (
        <div className="mt-3">
          <Alert>{error}</Alert>
        </div>
      ) : null}
      {progress ? <p className="mt-3 text-xs uppercase tracking-widest text-muted">{progress}</p> : null}

      {summary.scanned > 0 ? (
        <>
          <div className="mt-4 flex flex-wrap gap-2">
            {(Object.keys(ISSUE_LABELS) as QcIssue[]).map((issue) => (
              <span
                key={issue}
                className={`rounded-lg border px-2.5 py-1 text-xs font-semibold ${
                  summary.counts[issue] > 0 ? "border-ember/50 text-ember" : "border-edge text-muted"
                }`}
              >
                {ISSUE_LABELS[issue]} · {summary.counts[issue]}
              </span>
            ))}
          </div>
          {totalIssues === 0 ? (
            <p className="mt-3 text-sm text-muted">No issues found in the tracks checked so far.</p>
          ) : (
            <div className="mt-4 overflow-x-auto">
              <table className="data w-full">
                <thead>
                  <tr>
                    <th>Track</th>
                    <th>What was found</th>
                    <th className="text-right">Peak</th>
                    <th className="text-right">Lead / tail</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.offenders.map((row) => (
                    <tr key={row.mediaId}>
                      <td className="max-w-xs truncate">{row.title}</td>
                      <td className="text-sm">
                        {row.issues.map((issue) => (
                          <span key={issue} className="mr-2 whitespace-nowrap">
                            {ISSUE_LABELS[issue]}
                          </span>
                        ))}
                      </td>
                      <td className="text-right tabular-nums">
                        {row.peakDb === null ? "—" : `${row.peakDb.toFixed(1)} dB`}
                      </td>
                      <td className="text-right tabular-nums">
                        {row.leadSilenceSecs ?? 0}s / {row.tailSilenceSecs ?? 0}s
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      ) : null}
    </div>
  );
}
