"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { PanelUrlCheckResult } from "@/lib/panel-url-check";

/**
 * Admin → System overview → Server: the public address check.
 *
 * Runs when the overview opens and again when the button is pressed. The URL is
 * fetched from the server (not from this browser) because the problem it looks
 * for — nginx's stock welcome page standing in front of the panel — can be
 * hidden by this browser's own connection, and because a cross-origin fetch to
 * another port or scheme would be blocked here.
 */
type CheckState =
  | { kind: "checking" }
  | { kind: "failed"; detail: string }
  | { kind: "done"; result: PanelUrlCheckResult };

export function PanelUrlCheck() {
  const [state, setState] = useState<CheckState>({ kind: "checking" });
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    let alive = true;
    async function check() {
      try {
        const res = await fetch("/api/admin/panel-check", { cache: "no-store" });
        const data = (await res.json().catch(() => ({}))) as PanelUrlCheckResult & { error?: string };
        if (!alive) return;
        if (!res.ok) {
          setState({
            kind: "failed",
            detail: data.error || `The public URL check could not run (HTTP ${res.status}).`,
          });
          return;
        }
        setState({ kind: "done", result: data });
      } catch {
        if (alive) setState({ kind: "failed", detail: "Network error — could not run the public URL check." });
      }
    }
    void check();
    return () => {
      alive = false;
    };
  }, [nonce]);

  const result = state.kind === "done" ? state.result : null;
  const welcome = result?.state === "nginx-welcome";
  const url = result ? (result.finalUrl && result.finalUrl !== result.url ? `${result.url} → ${result.finalUrl}` : result.url) : null;

  function recheck() {
    setState({ kind: "checking" });
    setNonce((value) => value + 1);
  }

  return (
    <div className={`min-w-0 sm:col-span-2 ${welcome ? "rounded-lg border border-flame/40 bg-flame/10 p-3" : ""}`}>
      <dt className="text-[10px] font-semibold uppercase tracking-wider text-muted">Public panel URL</dt>
      <dd className="mt-0.5 space-y-1.5 text-sm font-medium">
        {state.kind === "checking" ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-normal text-muted">Loading the public panel URL…</span>
          </div>
        ) : state.kind === "failed" ? (
          <span className="text-xs font-normal text-muted">{state.detail}</span>
        ) : result ? (
          <>
            <div className="flex flex-wrap items-center gap-2">
              {result.state === "panel" ? <span className="badge badge-ok">panel</span> : null}
              {welcome ? <span className="badge badge-error">nginx welcome page</span> : null}
              {result.state === "other" ? <span className="badge badge-ember">not the panel</span> : null}
              {result.state === "http-error" ? <span className="badge badge-error">HTTP error</span> : null}
              {result.state === "unreachable" ? <span className="badge badge-ember">unreachable</span> : null}
              {result.state === "no-url" ? <span className="badge badge-stopped">not set</span> : null}
              {url ? (
                <span className="min-w-0 truncate font-mono text-xs font-normal text-muted" title={url}>
                  {url}
                </span>
              ) : null}
            </div>
            {welcome ? (
              <div className="space-y-1">
                <p className="text-xs font-semibold text-[#ff8a80]">
                  The public URL shows the nginx welcome page, not the panel.
                </p>
                <p className="text-[11px] leading-relaxed text-muted">
                  {result.detail} Check{" "}
                  <Link className="text-ember underline decoration-dotted hover:text-foreground" href="/admin/settings#panel-ports">
                    Server settings → Panel ports
                  </Link>{" "}
                  and{" "}
                  <Link className="text-ember underline decoration-dotted hover:text-foreground" href="/admin/settings/ssl">
                    SSL
                  </Link>
                  , or run the installer update again.
                </p>
              </div>
            ) : (
              <p className={`text-xs font-normal ${result.state === "panel" ? "text-[#57d98a]" : "text-muted"}`}>
                {result.detail}
              </p>
            )}
          </>
        ) : null}
        <div>
          <button
            type="button"
            className="btn btn-ghost !px-2.5 !py-1 !text-xs"
            disabled={state.kind === "checking"}
            onClick={recheck}
          >
            {state.kind === "checking" ? "Checking…" : "Check again"}
          </button>
        </div>
      </dd>
    </div>
  );
}
