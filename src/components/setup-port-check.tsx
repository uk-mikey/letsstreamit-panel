"use client";

import { useEffect, useRef, useState } from "react";
import {
  PORT_STATE_LABEL,
  applyBrowserResults,
  portStateTone,
  summarisePortChecks,
  type BrowserProbe,
  type PortCheckRow,
} from "@/lib/port-check";
import { isTlsPort, type PanelPortChoice } from "@/lib/panel-ports";
import type { InstallPortsReport } from "@/lib/port-probe";
import type { FirewallOpenReport } from "@/lib/firewall";

/** The badge class a state reads as, in the panel's own theme tokens. */
function stateBadge(state: PortCheckRow["state"]): string {
  switch (portStateTone(state)) {
    case "ok":
      return "badge badge-ok";
    case "busy":
      return "badge badge-ember";
    case "critical":
      return "badge badge-error";
    default:
      return "badge badge-stopped";
  }
}

/**
 * The browser half of the port check: the server can see its own listeners and its
 * own firewall, and nothing at all about the provider's security group. A request
 * from the operator's browser to `<host>:<port>` is the only probe that crosses
 * that gap — it resolves when *something* answered, which is why its result is
 * always read together with what the server found (`applyBrowserResults`).
 *
 * `no-cors` on purpose: the body is not wanted, only whether a connection
 * completed. It cannot run from an https page to a plain-HTTP port (the browser
 * blocks mixed content), so that case is reported as untested rather than as
 * unreachable — a false "blocked" would send an operator to a firewall for
 * nothing.
 *
 * Port 443 is the panel's own https (src/lib/panel-ports.ts), which changes both
 * halves of that rule: it *is* probed over `https:`, and it is only probed when
 * the page is on the name the certificate was issued for. Reaching it by the
 * server's IP would fail the handshake for a reason that has nothing to do with
 * the port — which is exactly the reading that sends an operator to their
 * firewall with a working listener behind it.
 *
 * The panel's internal port is different again: when this page was served on
 * another port (a reverse proxy, or a Docker port mapping such as `80:3000`),
 * the browser is already talking to the panel and probing the internal port
 * would report a false "blocked". That case is returned as `mapped`.
 */
async function probeFromBrowser(
  port: number,
  tlsDomain: string | null,
  internalPort: number
): Promise<BrowserProbe> {
  if (typeof window === "undefined") return "untested";
  const host = window.location.hostname || "localhost";
  const here = window.location.port
    ? Number(window.location.port)
    : window.location.protocol === "https:"
      ? 443
      : 80;
  if (port === internalPort && here !== port) return "mapped";
  if (isTlsPort(port)) {
    if (tlsDomain && tlsDomain !== host) return "untested";
  } else if (window.location.protocol === "https:") {
    return "untested";
  }
  const scheme = isTlsPort(port) ? "https:" : "http:";
  try {
    await fetch(`${scheme}//${host}:${port}/api/health`, {
      mode: "no-cors",
      cache: "no-store",
      signal: AbortSignal.timeout(6000),
    });
    return "reachable";
  } catch {
    return "unreachable";
  }
}

/**
 * "Are the ports this install needs open?" — the card the setup wizard shows.
 *
 * It asks the server (`GET /api/setup/ports`, which reads this host's listeners and
 * firewall) and then, for the ports an operator has to reach in a browser, probes
 * them from here — so both halves of "open" (the machine listening, and the path to
 * it being usable) are answered, each labelled with where the answer came from.
 */
export function SetupPortCheck({
  choice,
  allowOpen = false,
}: {
  choice: PanelPortChoice;
  /**
   * Show the "open the firewall" button. Admin → Server settings passes this;
   * the setup wizard does not, because the rules are added by whoever is
   * installing (install.sh opens them already) and the route behind the button
   * is admin-only.
   */
  allowOpen?: boolean;
}) {
  const [report, setReport] = useState<InstallPortsReport | null>(null);
  const [opening, setOpening] = useState(false);
  const [opened, setOpened] = useState<FirewallOpenReport | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const [probes, setProbes] = useState<Record<number, BrowserProbe>>({});
  const [error, setError] = useState<string | null>(null);
  // Starts true because the mount run is already in flight; every later state
  // update happens after an `await`, so nothing is set while React is still
  // rendering the first pass (the same shape as `cloudflare-proxy.tsx`).
  const [busy, setBusy] = useState(true);
  // Bumped by Check again: the load lives in the effect so that it cannot set state
  // synchronously, and the button only asks for another run.
  const [attempt, setAttempt] = useState(0);
  // Which run the answers belong to, so a slow reply from an earlier attempt (or
  // from a previous choice of panel ports) cannot overwrite a newer one.
  const run = useRef(0);

  useEffect(() => {
    const mine = ++run.current;
    let alive = true;
    (async () => {
      try {
        const res = await fetch(
          `/api/setup/ports?choice=${encodeURIComponent(choice)}${attempt > 0 ? "&fresh=1" : ""}`,
          { cache: "no-store" }
        );
        const data = (await res.json().catch(() => ({}))) as InstallPortsReport & { error?: string };
        if (!alive || mine !== run.current) return;
        if (!res.ok) {
          setError(data.error || `The port check could not run (HTTP ${res.status}).`);
          setReport(null);
          return;
        }
        setReport(data);

        // The browser probes run after the rows are on screen, so the operator
        // reads the answer the server already has rather than a spinner.
        const ports = Array.from(new Set(data.rows.flatMap((row) => row.browserPorts)));
        if (ports.length === 0) return;
        // The name the panel's certificate was issued for, so an https port is
        // only probed when this page is on that name.
        const tlsDomain = data.listeners?.tls?.certificate?.domain ?? null;
        const internalPort = data.listeners?.internalPort ?? 0;
        const answers = await Promise.all(ports.map((port) => probeFromBrowser(port, tlsDomain, internalPort)));
        if (!alive || mine !== run.current) return;
        const results: Record<number, BrowserProbe> = {};
        ports.forEach((port, index) => {
          results[port] = answers[index];
        });
        setProbes(results);
      } catch {
        if (alive && mine === run.current) setError("Network error — could not run the port check.");
      } finally {
        if (alive && mine === run.current) setBusy(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [choice, attempt]);

  function recheck() {
    setError(null);
    setProbes({});
    setBusy(true);
    setAttempt((n) => n + 1);
  }

  /**
   * Add every rule this install needs to the host firewall (src/lib/firewall.ts),
   * then check again so the rows show the firewall that is now really there
   * rather than the reading from before the rules existed.
   */
  async function openFirewall() {
    setOpening(true);
    setOpened(null);
    setOpenError(null);
    try {
      const res = await fetch("/api/admin/firewall", { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as FirewallOpenReport & { error?: string };
      if (!res.ok) {
        setOpenError(data.error || `The rules could not be added (HTTP ${res.status}).`);
        return;
      }
      setOpened(data);
      if (data.ok) recheck();
    } catch {
      setOpenError("Network error — could not reach the panel to add the rules.");
    } finally {
      setOpening(false);
    }
  }

  const rows = report ? applyBrowserResults(report.rows, probes) : [];
  const summary = rows.length > 0 ? summarisePortChecks(rows) : null;

  return (
    <div className="rounded-lg border border-edge bg-raised p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold">Port check</span>
            {summary ? (
              <span className={`badge ${summary.ok ? "badge-ok" : "badge-ember"}`}>
                {summary.open} of {summary.total} open
              </span>
            ) : null}
          </div>
          <p className="mt-1 text-xs leading-relaxed text-muted">
            Every port this card covers, checked on this machine and — for the panel&apos;s own ports
            — from this browser. Your provider&apos;s security group is invisible from the server, which
            is why the browser half is here too.
          </p>
          <p className="mt-1 text-xs leading-relaxed text-muted">
            Live video: this card probes every configured RTMP ingest port — MediaMTX,
            SRS, Red5 Pro, Red5 Free and NGINX RTMP.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {allowOpen && (report?.firewall.kind === "ufw" || report?.firewall.kind === "firewalld") ? (
            <button
              type="button"
              className="btn btn-primary !py-1.5 !text-xs"
              disabled={opening || busy}
              onClick={() => void openFirewall()}
            >
              {opening ? "Opening…" : `Open all ports in ${report.firewall.kind}`}
            </button>
          ) : null}
          <button
            type="button"
            className="btn btn-ghost !py-1.5 !text-xs"
            disabled={busy}
            onClick={recheck}
          >
            {busy ? "Checking…" : "Check again"}
          </button>
        </div>
      </div>

      {opened ? (
        <p className="mt-3 text-xs leading-relaxed text-muted">
          <span className="text-foreground">{opened.ok ? "Firewall: " : "Firewall: partly done — "}</span>
          {opened.detail}
        </p>
      ) : null}
      {openError ? <p className="mt-3 text-xs text-[#ff8a80]">{openError}</p> : null}

      {error ? <p className="mt-3 text-xs text-[#ff8a80]">{error}</p> : null}
      {!report && !error ? (
        <p className="mt-3 text-xs text-muted">Checking this host&apos;s ports…</p>
      ) : null}

      {rows.length > 0 ? (
        <div className="mt-3 space-y-2">
          {rows.map((row) => (
            <div key={row.id} className="rounded-lg border border-edge bg-raised px-3 py-2.5">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="text-xs font-semibold">{row.label}</span>
                <code className="font-mono text-[11px] text-muted">{row.ports}</code>
                <span className={stateBadge(row.state)}>{PORT_STATE_LABEL[row.state]}</span>
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-muted">{row.detail}</p>
              {row.fix ? <p className="mt-1 text-[11px] leading-relaxed text-ember">{row.fix}</p> : null}
            </div>
          ))}
        </div>
      ) : null}

      {summary && report ? (
        <p className="mt-3 text-xs leading-relaxed text-muted">
          {summary.sentence} Checked at {new Date(report.checkedAt).toLocaleTimeString()} — a port opened
          later, in the firewall or at your provider, is picked up by{" "}
          <span className="text-foreground">Check again</span>.
        </p>
      ) : null}
    </div>
  );
}
