"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Alert, CopyButton, Field } from "@/components/ui";
import { HeadingIcon } from "@/components/heading-icon";
import {
  CERTIFICATE_AUTHORITIES,
  CHALLENGE_METHODS,
  authorityDef,
  identifierLabel,
  methodDef,
  publicDnsSummary,
  renewsUnattended,
  supportsWildcard,
  type CertInfo,
  type CertificateAuthority,
  type ChallengeMethod,
  type DirectoryKey,
  type PendingChallengeView,
  type PreflightVerdict,
  type PublicDnsEntry,
} from "@/lib/acme-shared";

type DnsResult = {
  visible: boolean;
  found: string[];
  error: string | null;
  recordName: string;
  resolvers?: PublicDnsEntry[];
};

/** The reverse proxies `detectWebServers()` saw on the host (src/lib/web-services.ts). */
type WebServerInfo = {
  id: string;
  label: string;
  unit: string;
  binary: string | null;
  installed: boolean;
  active: boolean | null;
};

/** One sentence about what a reload/restart did. */
type ServiceStep = { service: string; ok: boolean; detail: string };

/**
 * How often a waiting DNS order is re-checked on its own. DNS propagates on its
 * own schedule — usually a minute or two — so this is fast enough to watch it
 * happen and slow enough that the public resolvers are not hammered.
 */
const DNS_POLL_MS = 30_000;

type SslStatus = {
  cert: CertInfo | null;
  email: string;
  directory: DirectoryKey;
  /** Which free CA the form is pointed at. */
  ca: CertificateAuthority;
  /** Per CA: are the EAB credentials it needs in the environment? */
  eabConfigured: Record<CertificateAuthority, boolean>;
  /** Per CA: is that authority's own API key saved (ZeroSSL)? */
  apiKeyConfigured: Record<CertificateAuthority, boolean>;
  challenge: ChallengeMethod;
  suggestedDomain: string;
  cloudflareDnsAvailable: boolean;
  pendingManual: boolean;
  issuing: boolean;
  pending: PendingChallengeView | null;
  paths: {
    pem: string;
    meta: string;
    /** Where the pair is published for nginx, when nginx is installed here. */
    nginxPem?: string | null;
    nginxKey?: string | null;
  };
  /** Present for a host that runs a reverse proxy the panel can reload. */
  services?: WebServerInfo[];
  /**
   * The panel's *own* https listener (src/lib/panel-listener.ts) — the thing that
   * answers on `https://<domain>` when there is no reverse proxy in front of the
   * panel. A certificate that reached Icecast and nothing else is exactly the
   * state this block exists to make visible.
   */
  panelTls?: {
    ports: number[];
    listeners: { port: number; state: "listening" | "failed" | "stopped"; detail: string; requests: number }[];
    serving: boolean;
    certificate: { installed: boolean; domain: string | null; notAfter: string | null };
    sentence: string;
  };
  /** Stations that are on air, and so still hold their startup certificate. */
  onAir?: { count: number; names: string[] };
};

/**
 * Admin → Server settings → SSL.
 *
 * The panel exists to answer two questions honestly: *which way can this server
 * prove a name it does not own*, and *why did it fail* if it did. So the method
 * picker states what each one needs before it is chosen, the wildcard rule is
 * spelled out on the field it applies to, and both failure paths have a
 * preflight of their own — the HTTP-01 reachability check and the DNS TXT
 * visibility check — because "Let's Encrypt: unauthorized" explains nothing.
 *
 * The manual DNS method is two steps by nature, so this panel keeps the waiting
 * order on screen with the exact record to create, copy buttons, and a Verify
 * that can be pressed minutes later (or after a reload — the order lives on the
 * server, not in this page). While an order waits, the public-resolver check
 * re-runs on a timer by itself: propagation is not something the operator should
 * have to poll by hand.
 */
export function SslManager() {
  const [status, setStatus] = useState<SslStatus | null>(null);
  const [domain, setDomain] = useState("");
  const [email, setEmail] = useState("");
  const [directory, setDirectory] = useState<DirectoryKey>("production");
  const [ca, setCa] = useState<CertificateAuthority>("letsencrypt");
  const [method, setMethod] = useState<ChallengeMethod>("http-01");
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [preflight, setPreflight] = useState<{ identifier: string; verdict: PreflightVerdict }[] | null>(null);
  const [dns, setDns] = useState<DnsResult | null>(null);
  const [needsForce, setNeedsForce] = useState(false);
  const [steps, setSteps] = useState<ServiceStep[] | null>(null);

  // The waiting order is identified by what it is, not by object identity: the
  // same order has to survive a re-render without restarting the poll, and a
  // different one has to start a fresh timer.
  const pendingKey = status?.pending
    ? `${status.pending.createdAt}:${status.pending.identifiers.join(",")}`
    : null;

  function apply(data: SslStatus) {
    setStatus(data);
    setDomain((prev) => prev || data.cert?.domain || data.suggestedDomain || "");
    setEmail((prev) => prev || data.email || "");
    setDirectory(data.directory);
    setCa(data.ca);
    setMethod(data.challenge);
  }

  // The first read runs inline: every state update below happens after an
  // `await`, so nothing is set while React is still rendering the first pass,
  // and `alive` covers the unmount.
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await fetch("/api/admin/ssl", { cache: "no-store" });
        const data = await res.json();
        if (!alive) return;
        if (res.ok) apply(data);
        else setError(data.error || "Could not load certificate status.");
      } catch {
        if (alive) setError("Network error.");
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  /**
   * While a manual DNS order is waiting, re-run the public-resolver check on a
   * timer: propagation happens on its own schedule, and nobody should have to
   * keep pressing Check DNS to watch for it. The immediate first look fills the
   * panel in on load; a background failure is swallowed and simply retried, so a
   * blip cannot drown the page in errors, and the timer stops the moment the
   * order does.
   */
  useEffect(() => {
    if (!pendingKey) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function checkOnce() {
      try {
        const res = await fetch("/api/admin/ssl", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "check-dns" }),
        });
        if (!res.ok) return;
        const data = (await res.json()) as { dns?: DnsResult };
        if (!stopped && data.dns) setDns(data.dns);
      } catch {
        /* a background check that fails is retried on the next tick */
      }
    }

    async function tick() {
      await checkOnce();
      if (!stopped) timer = setTimeout(tick, DNS_POLL_MS);
    }

    void checkOnce();
    timer = setTimeout(tick, DNS_POLL_MS);

    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [pendingKey]);

  /** One place for every POST, so the busy flag and the alerts cannot drift. */
  async function act(action: string, extra: Record<string, unknown> = {}): Promise<Record<string, unknown> | null> {
    setBusy(action);
    setError(null);
    setOk(null);
    setSteps(null);
    if (action !== "finish-manual") setNeedsForce(false);
    try {
      const res = await fetch("/api/admin/ssl", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, domain, email, directory, method, ca, ...extra }),
      });
      const data = (await res.json()) as Record<string, unknown> & {
        error?: string;
        message?: string;
        steps?: ServiceStep[];
      };
      if (res.ok) {
        apply(data as unknown as SslStatus);
        if (data.message) setOk(data.message);
        // Only the apply action answers with per-service steps.
        if (Array.isArray(data.steps)) setSteps(data.steps);
      } else {
        setError(data.error || "That did not go through.");
        if (data.needsForce) setNeedsForce(true);
      }
      return data;
    } catch {
      setError("Network error — the request may still be running, reload in a moment to check.");
      return null;
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    if (!confirm("Remove the active certificate? Icecast will fall back to the self-signed one.")) return;
    setBusy("remove");
    setError(null);
    setOk(null);
    try {
      const res = await fetch("/api/admin/ssl", { method: "DELETE" });
      const data = await res.json();
      if (!res.ok) setError(data.error || "Could not remove the certificate.");
      else {
        apply(data);
        setOk("Certificate removed — the self-signed fallback is active again.");
      }
    } catch {
      setError("Network error.");
    }
    setBusy(null);
  }

  const cert = status?.cert ?? null;
  const days = cert?.daysRemaining ?? 0;
  const state = !cert ? "none" : days <= 0 ? "expired" : days <= 14 ? "expiring" : "valid";
  const def = methodDef(method);
  const caDef = authorityDef(ca);
  const caLabel = caDef.label;
  // The one failure the operator can fix before spending a validation attempt:
  // a CA that wants External Account Binding and has no credentials to send.
  const eabMissing = caDef.eab !== null && !(status?.eabConfigured?.[ca] ?? true);
  const pending = status?.pending ?? null;
  const manual = method === "dns-manual";
  const names = (cert?.identifiers && cert.identifiers.length > 0 ? cert.identifiers : cert ? [cert.domain] : []).map(identifierLabel);

  return (
    <div className="space-y-6">
      {error ? <Alert>{error}</Alert> : null}
      {ok ? <Alert kind="ok">{ok}</Alert> : null}

      <div className="card p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="🔒" />Active certificate</h2>
            <p className="mt-1 text-sm text-muted">
              Used by the Icecast-family HTTPS listener (Icecast 2 and RSAS on port + 10000,
              Icecast KH on the station port itself) and any reverse proxy pointing at{" "}
              <code className="rounded bg-raised px-1.5 py-0.5 text-xs">
                {status?.paths.pem ?? "certs/letsencrypt/current.pem"}
              </code>
              .{" "}
              {status?.paths.nginxPem ? (
                <span className="block">
                  The copy nginx reads is published in its own tree:{" "}
                  <code className="rounded bg-raised px-1.5 py-0.5 text-xs">{status.paths.nginxPem}</code> +{" "}
                  <code className="rounded bg-raised px-1.5 py-0.5 text-xs">{status.paths.nginxKey}</code>.
                </span>
              ) : null}
            </p>
          </div>
          {loading ? (
            <span className="text-sm text-muted">Loading…</span>
          ) : state === "none" ? (
            <span className="badge badge-stopped">Self-signed only</span>
          ) : state === "valid" ? (
            <span className="badge badge-ok">Trusted · {days}d left</span>
          ) : state === "expiring" ? (
            <span className="badge badge-ember">Expiring · {days}d left</span>
          ) : (
            <span className="badge badge-error">Expired</span>
          )}
        </div>

        {cert ? (
          <div className="mt-4 space-y-3 text-sm">
            <div className="flex flex-wrap gap-x-6 gap-y-1">
              <span>Names {names.join(", ")}</span>
              <span className="text-muted">Issuer: {cert.issuer}</span>
              <span className="badge badge-stopped">{authorityDef(cert.ca).label}</span>
              <span className="badge badge-stopped">
                {cert.directory === "staging" ? "Staging (not trusted)" : "Production"}
              </span>
              <span className="badge badge-stopped">Verified by {methodDef(cert.challenge).label.split(" — ")[0]}</span>
            </div>
            <div className="flex flex-wrap gap-x-6 gap-y-1 text-muted">
              <span>
                Valid {new Date(cert.notBefore).toLocaleDateString()} → {new Date(cert.notAfter).toLocaleDateString()}
              </span>
              {cert.generatedAt ? <span>Issued {new Date(cert.generatedAt).toLocaleString()}</span> : null}
            </div>
            {renewsUnattended(cert.challenge) ? (
              <p className="text-xs text-muted">
                Auto-renewal runs in the background and re-issues this certificate when fewer than 30 days remain,
                using the same verification method.
              </p>
            ) : (
              <Alert>
                This certificate was validated with DNS records added by hand, so it cannot renew itself — the panel
                has nothing to create the TXT record with. Re-issue it here before it expires, or switch to the
                Cloudflare method so renewals happen on their own.
              </Alert>
            )}
            <div>
              <button className="btn btn-ghost !py-1.5 !text-sm" onClick={remove} disabled={busy !== null}>
                {busy === "remove" ? "Removing…" : "Remove certificate"}
              </button>
            </div>
          </div>
        ) : !loading ? (
          <p className="mt-4 text-sm text-muted">
            No trusted certificate yet — Icecast currently uses the self-signed fallback, which browsers warn about.
            Issue one below to make listener HTTPS trusted everywhere.
          </p>
        ) : null}
      </div>

      <div className="card p-6">
        <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="🔄" />Applying the certificate</h2>
        <p className="mt-1 text-sm text-muted">
          A certificate is only files until something reads it: nginx, Caddy and Apache keep the one they loaded at
          startup, and Icecast reads it when a station starts. The panel reloads the web server for you after every
          issue and renewal — restarting the stations is a button, because it cuts listeners for a few seconds.
        </p>

        {status?.onAir && status.onAir.count > 0 ? (
          <div className="mt-4">
            <Alert>
              {status.onAir.count === 1 ? "One station is on air" : `${status.onAir.count} stations are on air`} (
              {status.onAir.names.join(", ")}) and still serving the certificate it started with — Icecast reads the
              certificate once, at station start. A reload cannot reach it, so use the button below to restart.
            </Alert>
          </div>
        ) : null}

        {/* The panel's own https, and the honest sentence about it: an operator
            whose domain does not answer over https needs to know whether anything
            on this host serves 443 at all — before this, the page said "applied"
            while the certificate had reached Icecast and nothing else. */}
        {status?.panelTls ? (
          <div className="mt-4 space-y-2">
            <Alert kind={status.panelTls.serving ? "ok" : "error"}>
              <strong>Panel HTTPS:</strong> {status.panelTls.sentence}
            </Alert>
            {status.panelTls.listeners.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {status.panelTls.listeners.map((one) => (
                  <span
                    key={one.port}
                    className="inline-flex items-center gap-2 rounded-lg border border-edge bg-raised px-3 py-1.5 text-xs"
                    title={one.detail}
                  >
                    <span className={`badge ${one.state === "listening" ? "badge-ok" : "badge-error"}`}>
                      port {one.port}
                    </span>
                    {one.state === "listening" ? "serving https" : "not serving"}
                  </span>
                ))}
              </div>
            ) : null}
            {status.panelTls.ports.length === 0 ? (
              <p className="text-xs leading-relaxed text-muted">
                A reverse proxy in front of the panel serves https instead — nginx and Caddy both take their own
                certificate. Panel ports is in <Link href="/admin/settings" className="text-ember">Server settings</Link>.
              </p>
            ) : null}
          </div>
        ) : null}

        {status?.services && status.services.length > 0 ? (
          <div className="mt-4 flex flex-wrap gap-2">
            {status.services.map((s) => (
              <span
                key={s.id}
                className="inline-flex items-center gap-2 rounded-lg border border-edge bg-raised px-3 py-1.5 text-sm"
              >
                <span
                  className={`badge ${
                    !s.installed ? "badge-stopped" : s.active === false ? "badge-ember" : "badge-ok"
                  }`}
                >
                  {!s.installed
                    ? "not installed"
                    : s.active === false
                      ? "stopped"
                      : s.active === null
                        ? "installed"
                        : "running"}
                </span>
                {s.label}
              </span>
            ))}
          </div>
        ) : null}

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn btn-ghost !py-1.5 !text-sm"
            disabled={busy !== null}
            onClick={() => void act("apply")}
          >
            {busy === "apply" ? "Reloading…" : "Reload web server & restart stations"}
          </button>
          <span className="text-xs text-muted">
            Reloading keeps existing connections; restarting a station drops listeners for a few seconds.
          </span>
        </div>

        {steps ? (
          <div className="mt-4 space-y-2">
            {steps.map((s) => (
              <Alert key={s.service} kind={s.ok ? "ok" : "error"}>
                <strong>{s.service}:</strong> {s.detail}
              </Alert>
            ))}
          </div>
        ) : null}
      </div>

      {pending ? (
        <div className="card p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="⏳" />Waiting for your DNS record</h2>
              <p className="mt-1 text-sm text-muted">
                Started {new Date(pending.createdAt).toLocaleString()} for{" "}
                {pending.identifiers.map(identifierLabel).join(", ")} ({authorityDef(pending.ca).label}, {pending.directory}). Create this record at your
                DNS provider, then press Verify — the order stays here until you do, even across restarts.
              </p>
            </div>
            <span className="badge badge-ember">awaiting TXT</span>
          </div>

          <div className="mt-4 space-y-3">
            {pending.entries.length === 0 ? (
              <p className="text-sm text-muted">
                {authorityDef(pending.ca).label} already has a valid authorization for these names, so there is nothing
                to create — press Verify to finish.
              </p>
            ) : null}
            {pending.entries.map((entry) => (
              <div key={entry.value} className="rounded-lg border border-edge bg-raised p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold uppercase tracking-wide text-muted">
                    TXT record p{entry.identifier === pending.identifiers[0] ? "1" : "2"} · {identifierLabel(entry.identifier)}
                  </span>
                </div>
                <dl className="mt-2 space-y-2 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <dt className="w-14 shrink-0 text-muted">Name</dt>
                    <dd className="min-w-0 flex-1 break-all font-mono text-xs">{entry.recordName}</dd>
                    <CopyButton value={entry.recordName} label="Copy name" />
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <dt className="w-14 shrink-0 text-muted">Value</dt>
                    <dd className="min-w-0 flex-1 break-all font-mono text-xs">{entry.value}</dd>
                    <CopyButton value={entry.value} label="Copy value" />
                  </div>
                </dl>
              </div>
            ))}
            {pending.entries.length > 1 ? (
              <p className="text-xs text-muted">
                Both values go on <strong>the same name</strong> — two TXT records, not one record with two values.
                Delete them again after the certificate is issued.
              </p>
            ) : null}
          </div>

          {dns ? (
            <div className="mt-4">
              {dns.error ? (
                <Alert>
                  Could not look up {dns.recordName} from this server ({dns.error}). That may be this server&apos;s own
                  resolver — press Verify and let {authorityDef(pending.ca).label} decide.
                </Alert>
              ) : dns.visible ? (
                <Alert kind="ok">
                  {dns.recordName} already answers with the value this order needs — {authorityDef(pending.ca).label}{" "}
                  should be able to validate it.
                </Alert>
              ) : (
                <Alert>
                  {dns.recordName} does not answer with this order&apos;s value yet
                  {dns.found.length > 0 ? ` (it holds ${dns.found.length} other value(s))` : ""}. DNS propagation can
                  take a few minutes.
                </Alert>
              )}
              {dns.resolvers && dns.resolvers.length > 0 ? (
                <div className="mt-3 space-y-2">
                  <p className="text-xs font-semibold uppercase tracking-wide text-muted">
                    Public DNS · {publicDnsSummary(dns.resolvers)}
                  </p>
                  {dns.resolvers.map((r) => (
                    <div key={r.id} className="flex flex-wrap items-center gap-2 text-sm">
                      <span
                        className={`badge ${r.visible ? "badge-ok" : r.error ? "badge-error" : "badge-ember"}`}
                      >
                        {r.visible ? "visible" : r.error ? "unreachable" : "missing"}
                      </span>
                      <span className="font-medium">{r.label}</span>
                      <span className="text-xs text-muted">{r.by}</span>
                      {r.error ? <span className="text-xs text-muted">({r.error})</span> : null}
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <button className="btn btn-primary" disabled={busy !== null} onClick={() => void act("finish-manual")}>
              {busy === "finish-manual" ? `Asking ${authorityDef(pending.ca).label}…` : "Verify & install"}
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              disabled={busy !== null}
              onClick={async () => {
                const data = await act("check-dns");
                const result = data?.dns as DnsResult | undefined;
                if (result) setDns(result);
              }}
            >
              {busy === "check-dns" ? "Checking DNS…" : "Check DNS"}
            </button>
            {needsForce ? (
              <button
                type="button"
                className="btn btn-ghost"
                disabled={busy !== null}
                onClick={() => void act("finish-manual", { force: true })}
              >
                Continue anyway
              </button>
            ) : null}
            <button
              type="button"
              className="btn btn-ghost"
              disabled={busy !== null}
              onClick={() => {
                if (confirm("Cancel this waiting DNS challenge?")) void act("cancel-manual");
              }}
            >
              {busy === "cancel-manual" ? "Cancelling…" : "Cancel"}
            </button>
            <span className="text-xs text-muted">
              Checked automatically every {DNS_POLL_MS / 1000}s while this order waits. Verification asks{" "}
              {authorityDef(pending.ca).label} to read the record; it can take a minute.
            </span>
          </div>
        </div>
      ) : null}

      <div className="card p-6">
        <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="🏛️" />Which authority issues it</h2>
        <p className="mt-1 text-sm text-muted">
          Three free certificate authorities speak ACME, and the panel talks to all of them from here — no certbot and
          no shell access. The choice is saved with the certificate and used for renewals too, so a renewal goes back
          to the authority that issued it.
        </p>
        <div className="mt-4 grid gap-3">
          {CERTIFICATE_AUTHORITIES.map((a) => {
            const selected = ca === a.id;
            const missing = a.eab !== null && !(status?.eabConfigured?.[a.id] ?? true);
            return (
              <label
                key={a.id}
                className={`card p-4 transition ${
                  selected ? "!border-ember bg-ember/5" : "hover:border-edge-strong"
                } cursor-pointer`}
              >
                <span className="flex flex-wrap items-center gap-2">
                  <input
                    type="radio"
                    name="acme-ca"
                    className="h-4 w-4 accent-[#ff6a1a]"
                    checked={selected}
                    onChange={() => setCa(a.id)}
                  />
                  <span className="font-semibold">{a.label}</span>
                  <span className="badge badge-ok">free</span>
                  <span className="badge badge-stopped">{a.days}-day certificates</span>
                  {a.wildcard ? <span className="badge badge-ok">wildcards</span> : null}
                  {a.eab ? (
                    (status?.apiKeyConfigured?.[a.id] ?? false) ? (
                      <span className="badge badge-stopped">API key saved</span>
                    ) : missing ? (
                      <span className="badge badge-error">
                        {a.id === "googletrust" ? "needs EAB keys" : "needs its API key"}
                      </span>
                    ) : (
                      <span className="badge badge-stopped">EAB configured</span>
                    )
                  ) : null}
                  {!a.staging ? <span className="badge badge-stopped">no test directory</span> : null}
                </span>
                <span className="mt-2 block text-sm text-muted">Needs: {a.account}</span>
                {selected ? (
                  <>
                    <span className="mt-1 block text-xs text-muted">Limit: {a.limit}</span>
                    {a.notes.map((n) => (
                      <span key={n} className="mt-1 block text-xs text-muted">
                        · {n}
                      </span>
                    ))}
                  </>
                ) : null}
              </label>
            );
          })}
        </div>
        {eabMissing && caDef.eab ? (
          <div className="mt-4">
            {caDef.apiKey ? (
              <Alert>
                {caLabel} will not register this panel without External Account Binding. Save{" "}
                <code className="code">{caDef.apiKey.env}</code> on the TLS certificates card in{" "}
                <strong>Admin → Integrations</strong> — {caDef.apiKey.hint} The panel fetches this account&apos;s EAB
                credentials over the API before it registers, so no pair has to be pasted; saving{" "}
                <code className="code">{caDef.eab.kidEnv}</code> and <code className="code">{caDef.eab.hmacEnv}</code>{" "}
                yourself ({caDef.eab.where}) is honoured as an override if you prefer. Until then, issuing here will be
                refused rather than sent.
              </Alert>
            ) : (
              <Alert>
                {caLabel} will not register this panel without External Account Binding. The pair comes from a Google
                Cloud project — {caDef.eab.where} — and a plain Google API key cannot create one. Save{" "}
                <code className="code">{caDef.eab.kidEnv}</code> and <code className="code">{caDef.eab.hmacEnv}</code> on
                the TLS certificates card in <strong>Admin → Integrations</strong>, then reload this page. The HMAC key
                is base64, so paste it exactly as {caLabel} showed it. Until then, issuing here will be refused rather
                than sent.
              </Alert>
            )}
          </div>
        ) : null}
        {cert?.ca && cert.ca !== ca ? (
          <p className="mt-3 text-xs text-muted">
            The active certificate was issued by {authorityDef(cert.ca).label}. Issuing below replaces it with one from{" "}
            {caLabel}.
          </p>
        ) : null}
      </div>

      <div className="card p-6">
        <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="🧭" />How {caLabel} verifies this server</h2>
        <p className="mt-1 text-sm text-muted">
          A certificate authority only issues for a name you can prove you control. Pick how this server proves it —
          the choice is saved with the certificate and used for renewals too.
        </p>
        <div className="mt-4 grid gap-3">
          {CHALLENGE_METHODS.map((m) => {
            const unavailable = m.id === "dns-cloudflare" && status && !status.cloudflareDnsAvailable;
            const selected = method === m.id;
            return (
              <label
                key={m.id}
                className={`card p-4 transition ${
                  selected ? "!border-ember bg-ember/5" : "hover:border-edge-strong"
                } ${unavailable ? "opacity-70" : "cursor-pointer"}`}
              >
                <span className="flex flex-wrap items-center gap-2">
                  <input
                    type="radio"
                    name="acme-method"
                    className="h-4 w-4 accent-[#ff6a1a]"
                    checked={selected}
                    disabled={!!unavailable}
                    onChange={() => setMethod(m.id)}
                  />
                  <span className="font-semibold">{m.label}</span>
                  {m.wildcard ? <span className="badge badge-ok">wildcards</span> : null}
                  {m.unattended ? (
                    <span className="badge badge-stopped">auto-renews</span>
                  ) : (
                    <span className="badge badge-ember">manual renewal</span>
                  )}
                  {unavailable ? <span className="badge badge-error">needs Cloudflare keys</span> : null}
                </span>
                <span className="mt-2 block text-sm text-muted">{m.how}</span>
                <span className="mt-1 block text-xs text-muted">Needs: {m.needs}</span>
                {selected
                  ? m.notes.map((n) => (
                      <span key={n} className="mt-1 block text-xs text-muted">
                        · {n}
                      </span>
                    ))
                  : null}
              </label>
            );
          })}
        </div>
      </div>

      <form
        className="card p-6"
        onSubmit={(e) => {
          e.preventDefault();
          void act(manual ? "start-manual" : "issue");
        }}
      >
        <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="🔐" />{cert ? "Re-issue certificate" : "Issue certificate"}</h2>
        <p className="mt-1 text-sm text-muted">
          {manual
            ? "Two steps: the panel places the order and shows the TXT record, you create it, then you verify."
            : def.type === "http-01"
              ? `One step: ${caLabel} fetches a token from this panel over port 80 while you wait. Usually 10–30 seconds.`
              : "One step: the panel creates the challenge record in Cloudflare and removes it again afterwards."}
        </p>

        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <Field
            label="Domain"
            hint={
              supportsWildcard(method)
                ? "One name, or a bare domain and its wildcard: example.com, *.example.com. A wildcard does not cover the bare domain — ask for both if you need both."
                : "Fully-qualified hostname resolving to this server. A wildcard needs a DNS method."
            }
          >
            <input
              className="input"
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
              placeholder={supportsWildcard(method) ? "radio.example.com, *.radio.example.com" : "radio.example.com"}
              required
            />
          </Field>
          <Field label="Contact email" hint={`${caLabel} sends expiry warnings here.`}>
            <input
              className="input"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              required
            />
          </Field>
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          {[
            {
              id: "production" as const,
              title: "Production",
              desc: `Trusted by browsers and players. ${caDef.limit}`,
              disabled: false,
            },
            {
              id: "staging" as const,
              title: "Staging (testing)",
              desc: caDef.staging
                ? "Untrusted test certificates — use while rehearsing the setup."
                : `${caDef.label} publishes no test directory, so this makes no difference: the request goes to production.`,
              disabled: !caDef.staging,
            },
          ].map((opt) => (
            <label
              key={opt.id}
              className={`card p-4 transition ${
                directory === opt.id ? "!border-ember bg-ember/5" : "hover:border-edge-strong"
              } ${opt.disabled ? "opacity-70" : "cursor-pointer"}`}
            >
              <span className="flex items-center gap-2">
                <input
                  type="radio"
                  name="acme-directory"
                  className="h-4 w-4 accent-[#ff6a1a]"
                  checked={directory === opt.id}
                  disabled={opt.disabled}
                  onChange={() => setDirectory(opt.id)}
                />
                <span className="font-semibold">{opt.title}</span>
              </span>
              <span className="mt-1 block text-xs text-muted">{opt.desc}</span>
            </label>
          ))}
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button className="btn btn-primary" disabled={busy !== null || (status?.issuing ?? false) || !!pending}>
            {busy === "issue" || busy === "start-manual"
              ? manual
                ? "Placing the order…"
                : `Validating with ${caLabel}…`
              : manual
                ? "Start & show the TXT record"
                : cert
                  ? "Re-issue"
                  : "Generate certificate"}
          </button>
          {def.type === "http-01" ? (
            <button
              type="button"
              className="btn btn-ghost"
              disabled={busy !== null}
              onClick={async () => {
                const data = await act("check-http");
                setPreflight((data?.results as { identifier: string; verdict: PreflightVerdict }[]) ?? null);
              }}
            >
              {busy === "check-http" ? "Checking port 80…" : "Check HTTP-01 reachability first"}
            </button>
          ) : null}
          <span className="text-xs text-muted">Runs in-process — no certbot and no shell access. {caDef.limit}</span>
        </div>

        {preflight ? (
          <div className="mt-4 space-y-3">
            {preflight.map((r) => (
              <Alert key={r.identifier} kind={r.verdict.ok ? "ok" : "error"}>
                <strong>{r.identifier}:</strong> {r.verdict.message}
              </Alert>
            ))}
          </div>
        ) : null}
      </form>
    </div>
  );
}
