"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { AutoUpdateReport } from "@/lib/auto-update";

/**
 * The panel's own release, with the check beside it — it belongs with the facts
 * that identify this server (Admin → System overview → Server), not in the nav
 * bar, which has to stay about where you can go.
 *
 * The check runs when the overview opens and again on the button, so the answer
 * is never older than a page load. The feed's address is never rendered; the
 * payload does not carry it either.
 */
type CheckState =
  | { kind: "checking" }
  | { kind: "failed" }
  | { kind: "done"; report: AutoUpdateReport };

export function ReleaseCheck({ version }: { version: string }) {
  // Starts "checking" because the effect below checks on mount: nothing is set
  // synchronously there, so the first render is already the honest one.
  const [state, setState] = useState<CheckState>({ kind: "checking" });
  // Bumped by the button: the effect below is the one place that fetches, so the
  // opening check and a re-check cannot drift apart.
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    let alive = true;
    async function check() {
      try {
        const res = await fetch("/api/updates", { cache: "no-store" });
        if (!alive) return;
        if (!res.ok) {
          setState({ kind: "failed" });
          return;
        }
        const data = (await res.json()) as AutoUpdateReport;
        if (alive) setState({ kind: "done", report: data });
      } catch {
        if (alive) setState({ kind: "failed" });
      }
    }
    void check();
    return () => {
      alive = false;
    };
  }, [nonce]);

  const report = state.kind === "done" ? state.report : null;
  // A report with no `checkedAt` is the feed having answered nothing, which is
  // not the same as "up to date" — that would be a promise nobody made.
  const unchecked = !!report && report.checkedAt === null;
  const upToDate = !!report && report.checkedAt !== null && !report.updateAvailable;
  const latest = report?.latestVersion ?? null;
  const recheck = () => {
    setState({ kind: "checking" });
    setNonce((value) => value + 1);
  };

  return (
    <div className="min-w-0 sm:col-span-2">
      <dt className="text-[10px] font-semibold uppercase tracking-wider text-muted">Release</dt>
      <dd className="mt-0.5 flex flex-wrap items-center gap-2 text-sm font-medium">
        <span>v{version}</span>
        {state.kind === "checking" ? (
          <span className="text-xs font-normal text-muted">Checking for updates…</span>
        ) : (
          <>
            {state.kind === "failed" ? (
              <span className="text-xs font-normal text-muted">
                Could not reach this panel&apos;s update check.
              </span>
            ) : unchecked ? (
              <span className="text-xs font-normal text-muted">
                The release feed answered nothing{report?.error ? `: ${report.error}` : ""}.
              </span>
            ) : upToDate ? (
              <span className="badge badge-ok">up to date</span>
            ) : (
              // The update itself is started in Admin → Server settings →
              // Update; the badge is the way there, so "available" is never a
              // dead end.
              <Link
                href="/admin/settings/update"
                className="badge badge-ember"
                title={report?.notes ?? "A newer release of the panel is available."}
              >
                v{latest} available →
              </Link>
            )}
            <button type="button" className="btn btn-ghost !px-2.5 !py-1 !text-xs" onClick={recheck}>
              Check again
            </button>
          </>
        )}
      </dd>
      {report && report.updateAvailable && report.notes ? (
        <p className="mt-1 text-xs text-muted">{report.notes}</p>
      ) : null}
    </div>
  );
}
