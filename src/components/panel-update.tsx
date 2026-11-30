"use client";

import { useEffect, useRef, useState } from "react";
import { HeadingIcon } from "@/components/heading-icon";

/**
 * The panel's update card (Admin → Server settings).
 *
 * It does two things the overview's release line cannot: it starts the
 * installer, and it shows what the installer said. An update rebuilds this app
 * and restarts the panel, so the card keeps polling while it runs, tolerates the
 * moment the server is not there to answer, and reads the result back from the
 * server once it is — see src/lib/panel-update.ts for where that result lives.
 */
type UpdateRun = {
  running: boolean;
  startedAt: string | null;
  finishedAt: string | null;
  exitCode: number | null;
  fromVersion: string;
  toVersion: string | null;
  ok: boolean | null;
};

type Report = {
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  notes: string | null;
  runningNotes: string;
  publishedAt: string | null;
  checkedAt: string | null;
  error: string | null;
  canUpdate: boolean;
  reason: string | null;
  script: string;
  status: UpdateRun;
  log: string[];
};

function when(iso: string | null): string {
  if (!iso) return "";
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  return at.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export function PanelUpdate() {
  const [report, setReport] = useState<Report | null>(null);
  const [checking, setChecking] = useState(false);
  const [starting, setStarting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [unreachable, setUnreachable] = useState(false);
  // One fetch site, keyed by `nonce`: mount, the check button and the poll while
  // an update runs all go through the effect below, so they cannot drift apart.
  const [nonce, setNonce] = useState(0);
  // "Check again" wants a new answer from the feed, not the six-hour-old one;
  // a ref keeps that request one-shot without re-rendering for it.
  const fresh = useRef(false);
  const bump = () => setNonce((value) => value + 1);

  useEffect(() => {
    let alive = true;
    (async () => {
      const askFresh = fresh.current;
      fresh.current = false;
      try {
        const res = await fetch(`/api/admin/update${askFresh ? "?fresh=1" : ""}`, { cache: "no-store" });
        const data = (await res.json()) as Report & { error?: string };
        if (!alive) return;
        if (!res.ok) {
          setNotice(data.error ?? "Could not read the update state.");
          return;
        }
        setReport(data);
        setUnreachable(false);
      } catch {
        // The panel restarts itself as the last step of an update: while it is
        // away this poll cannot answer, which is expected, not a failure.
        if (alive) setUnreachable(true);
      } finally {
        if (alive) setChecking(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [nonce]);

  // Poll only while an update runs; a finished one is read once on the next
  // visit, because the answer is on disk.
  useEffect(() => {
    if (!report?.status.running) return;
    const timer = setInterval(bump, 3000);
    return () => clearInterval(timer);
  }, [report?.status.running]);

  function checkAgain() {
    setChecking(true);
    setNotice(null);
    fresh.current = true;
    bump();
  }

  async function updateNow() {
    const target = report?.latestVersion ? `v${report.latestVersion}` : "the newest release";
    if (
      !confirm(
        `Update this panel to ${target} now?\n\nThe installer downloads the new release, rebuilds the panel and restarts it. Streaming engines and stations keep running — it is the panel that restarts.`
      )
    ) {
      return;
    }
    setStarting(true);
    setNotice(null);
    try {
      const res = await fetch("/api/admin/update", { method: "POST" });
      const data = (await res.json()) as Report & { error?: string };
      if (!res.ok) {
        setNotice(data.error ?? "Could not start the update.");
        return;
      }
      setReport(data);
    } catch {
      setNotice("The panel did not answer the request — check its log on the server.");
    } finally {
      setStarting(false);
    }
  }

  if (!report) {
    return (
      <div className="card p-6">
        <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="⬆️" />Panel update</h2>
        <p className="mt-1 text-sm text-muted">
          {notice ?? "Reading this panel's release…"}
        </p>
      </div>
    );
  }

  const run = report.status;
  const updated = run.ok === true && !run.running;
  const interrupted = !run.running && run.startedAt !== null && run.exitCode === null;
  const failed = run.ok === false;

  return (
    <div id="panel-update" className="card scroll-mt-20 p-6">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="⬆️" />Panel update</h2>
          <p className="mt-1 text-sm text-muted">
            This server runs <span className="font-medium">v{report.currentVersion}</span>.
            Updating runs the installer here: it refreshes the source, rebuilds, and restarts the panel — stations
            and their streaming engines keep running.
          </p>
        </div>
        <span
          className={`badge ${
            run.running ? "badge-ember" : report.updateAvailable ? "badge-ember" : report.error ? "badge-stopped" : "badge-ok"
          }`}
        >
          {run.running
            ? "updating"
            : report.updateAvailable
              ? `v${report.latestVersion} available`
              : report.error
                ? "unknown"
                : "up to date"}
        </span>
      </div>

      {report.updateAvailable ? (
        <div className="mt-4 rounded-lg border border-edge bg-raised p-3">
          <p className="text-sm font-medium">
            v{report.latestVersion} is out{report.publishedAt ? ` — ${when(report.publishedAt)}` : ""}.
          </p>
          {report.notes ? <p className="mt-1 text-sm text-muted">{report.notes}</p> : null}
        </div>
      ) : null}

      {!report.updateAvailable ? (
        <div className="mt-4 rounded-lg border border-edge bg-raised p-3">
          <p className="text-sm font-medium">v{report.currentVersion} — this build</p>
          <p className="mt-1 text-sm text-muted">{report.runningNotes}</p>
        </div>
      ) : null}

      {report.error ? (
        <p className="mt-3 text-xs text-muted">
          The release feed could not be read ({report.error}), so no newer release is known right now.
        </p>
      ) : null}

      {run.running ? (
        <p className="mt-3 text-sm">
          Updating from v{run.fromVersion}
          {run.toVersion ? ` to v${run.toVersion}` : ""} — started {when(run.startedAt)}. The panel goes away for a
          moment at the end while it restarts.
        </p>
      ) : null}

      {updated ? (
        <p className="mt-3 text-sm text-[#57d98a]">
          Updated — the panel restarted on the new build. Reload to use it.
        </p>
      ) : null}
      {failed ? (
        <p className="mt-3 text-sm text-[#ff8a80]">
          The installer stopped with exit code {run.exitCode}. The previous build is still serving; the log below
          says what failed.
        </p>
      ) : null}
      {interrupted ? (
        <p className="mt-3 text-sm text-muted">
          The updater did not report a result (it was interrupted, or the panel restarted before it finished).
          Check the log below and the release this server is on.
        </p>
      ) : null}
      {unreachable && run.running ? (
        <p className="mt-3 text-sm text-muted">
          Waiting for the panel to answer again — it restarts as the last step of the update.
        </p>
      ) : null}

      {notice ? <p className="mt-3 text-sm text-[#ff8a80]">{notice}</p> : null}
      {!report.canUpdate && report.reason ? <p className="mt-3 text-xs text-muted">{report.reason}</p> : null}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="btn btn-primary"
          disabled={!report.updateAvailable || !report.canUpdate || run.running || starting}
          onClick={() => void updateNow()}
        >
          {starting ? "Starting…" : run.running ? "Updating…" : "Update now"}
        </button>
        <button
          type="button"
          className="btn btn-ghost"
          disabled={checking || run.running}
          onClick={() => void checkAgain()}
        >
          {checking ? "Checking…" : "Check again"}
        </button>
        {run.startedAt ? (
          <span className="text-xs text-muted">
            Last update: {when(run.startedAt)}
            {run.exitCode !== null ? ` · exit ${run.exitCode}` : ""}
          </span>
        ) : null}
      </div>

      {report.log.length ? (
        <div className="mt-4">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-muted">Installer output</div>
          <pre className="codeblock mt-1 max-h-64 overflow-auto whitespace-pre-wrap text-[11px]">
            {report.log.join("\n")}
          </pre>
        </div>
      ) : null}

      <p className="mt-4 text-xs text-muted">
        Run it yourself: <code className="font-mono">curl -fsSL {report.script} | sudo sh -s -- update</code>
      </p>
    </div>
  );
}
