"use client";

import { useState } from "react";
import { Alert } from "@/components/ui";
import { HeadingIcon } from "@/components/heading-icon";

type Report = {
  dryRun: boolean;
  imported: { path: string; title: string | null }[];
  duplicates: { path: string; reason: string }[];
  missing: string[];
  rejected: { entry: string; reason: string }[];
};

/**
 * Bulk library import (src/lib/library-import.ts): paste an M3U, or one file
 * path per line, for files already sitting in this station's media folder —
 * copied in over FTP, or exported from another panel. Check first (nothing is
 * written), then import. Existing tracks are skipped, never duplicated.
 */
export function LibraryImport({ stationId }: { stationId: string }) {
  const [text, setText] = useState("");
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"check" | "import" | null>(null);

  async function run(dryRun: boolean) {
    setBusy(dryRun ? "check" : "import");
    setError("");
    setReport(null);
    try {
      const res = await fetch(`/api/stations/${stationId}/media/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, dryRun }),
      });
      const data = (await res.json()) as Report & { error?: string };
      if (!res.ok) setError(data.error || "The import could not run.");
      else setReport(data);
    } catch {
      setError("Network error — try again.");
    }
    setBusy(null);
  }

  return (
    <div className="card p-6">
      <h2 className="flex items-center gap-2 font-bold">
        <HeadingIcon icon="📥" />
        Import a library
      </h2>
      <p className="mt-1 text-sm text-muted">
        Paste an M3U, or one path per line. Paths may be relative to this station&rsquo;s media folder
        or absolute inside it. Nothing outside that folder is accepted, and tracks already in the
        library are skipped. Check first — it writes nothing.
      </p>
      <textarea
        className="input mt-3 min-h-[140px] w-full font-mono text-xs"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={"#EXTM3U\nDaft Punk - One More Time.mp3\n/var/lib/letsstreamit/stations/…/Track.flac"}
        spellCheck={false}
      />
      {error ? <Alert kind="error">{error}</Alert> : null}
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          className="btn btn-ghost !py-1.5 !text-sm"
          disabled={busy !== null || !text.trim()}
          onClick={() => void run(true)}
        >
          {busy === "check" ? "Checking…" : "Check"}
        </button>
        <button
          type="button"
          className="btn btn-primary !py-1.5 !text-sm"
          disabled={busy !== null || !text.trim()}
          onClick={() => void run(false)}
        >
          {busy === "import" ? "Importing…" : "Import"}
        </button>
      </div>
      {report ? (
        <div className="mt-4 space-y-2 text-sm">
          <Alert kind="ok">
            {report.dryRun ? "Check only — nothing was written. " : ""}
            {report.imported.length} {report.dryRun ? "would be imported" : "imported"},{" "}
            {report.duplicates.length} skipped as duplicates, {report.missing.length} missing,{" "}
            {report.rejected.length} refused.
          </Alert>
          {report.imported.length > 0 ? (
            <p className="text-muted">
              {report.imported
                .slice(0, 5)
                .map((row) => row.title || row.path.split("/").pop())
                .join(" · ")}
              {report.imported.length > 5 ? ` … +${report.imported.length - 5} more` : ""}
            </p>
          ) : null}
          {report.missing.length > 0 ? (
            <p className="text-muted">Not on disk: {report.missing.slice(0, 5).join(", ")}{report.missing.length > 5 ? " …" : ""}</p>
          ) : null}
          {report.rejected.length > 0 ? (
            <ul className="list-inside list-disc text-muted">
              {report.rejected.slice(0, 5).map((row) => (
                <li key={row.entry}>
                  <span className="font-mono text-xs">{row.entry}</span> — {row.reason}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
