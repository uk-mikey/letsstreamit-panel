"use client";

import { useEffect, useState } from "react";
import { Alert, Field } from "@/components/ui";
import { HeadingIcon } from "@/components/heading-icon";
import {
  SSL_MODES,
  isIpLiteral,
  ttlLabel,
  validSslMode,
  type SslMode,
} from "@/lib/cloudflare-shared";
import type { CloudflareProxySnapshot } from "@/lib/cloudflare";

/**
 * Admin → Server settings → Cloudflare.
 *
 * The subject is this panel's own hostname: it is the one record whose orange
 * cloud an operator actually needs to flip, and the panel is the only thing
 * that knows both the hostname it is served on and this server's public
 * address. Everything shown comes from one snapshot request, and every change
 * answers with a fresh snapshot, so the panel never displays a state it has not
 * read back.
 */
export function CloudflareProxyPanel() {
  const [snap, setSnap] = useState<CloudflareProxySnapshot | null>(null);
  const [ip, setIp] = useState("");
  const [mode, setMode] = useState<SslMode>("strict");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  function apply(data: CloudflareProxySnapshot) {
    setSnap(data);
    if (data.originIp) setIp((prev) => prev || data.originIp || "");
    if (validSslMode(data.sslMode)) setMode(data.sslMode);
  }

  // The load runs as an inline async IIFE inside the effect, and every state
  // update happens after its `await`, so nothing is set synchronously while
  // React is still rendering the first pass. `alive` covers the unmount.
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await fetch("/api/admin/cloudflare", { cache: "no-store" });
        const data = await res.json();
        if (!alive) return;
        if (!res.ok) {
          setError(data.error || "Could not read the Cloudflare zone.");
        } else {
          setSnap(data);
          // Seed the controls from what is actually there, so the first click
          // cannot submit a value nobody chose.
          if (data.originIp) setIp(data.originIp);
          if (validSslMode(data.sslMode)) setMode(data.sslMode);
        }
      } catch {
        if (alive) setError("Network error.");
      }
      if (alive) setLoading(false);
    })();
    return () => {
      alive = false;
    };
  }, []);

  async function act(action: string, extra: Record<string, unknown> = {}) {
    setBusy(action);
    setError(null);
    setOk(null);
    setWarning(null);
    try {
      const res = await fetch("/api/admin/cloudflare", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...extra }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "That change did not go through.");
        // A failed call still carries the current snapshot when it could read
        // one, which keeps the panel from showing a stale orange cloud.
        if (data.record !== undefined || data.state) apply(data);
      } else {
        apply(data);
        setOk(data.message ?? "Saved.");
        setWarning(data.warning ?? null);
      }
    } catch {
      setError("Network error — the change may not have been applied.");
    }
    setBusy(null);
  }

  const state = snap?.state;
  const record = snap?.record ?? null;
  const sslWarning = state?.state === "proxied" && state.sslWarning;

  if (loading) {
    return (
      <div className="card p-6">
        <p className="text-sm text-muted">Reading the Cloudflare zone…</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {error ? <Alert>{error}</Alert> : null}
      {ok ? <Alert kind="ok">{ok}</Alert> : null}
      {warning ? <Alert>{warning}</Alert> : null}
      {sslWarning && !warning ? (
        <Alert>
          This hostname is proxied, but the zone&apos;s SSL mode is{" "}
          <strong>{snap?.sslLabel}</strong> — the edge cannot reach the panel over HTTPS, so
          sign-in will redirect in a loop. Set it to <strong>Full (strict)</strong> below.
        </Alert>
      ) : null}

      <div className="card p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="☁️" />Cloudflare proxy</h2>
            <p className="mt-1 text-sm text-muted">
              The orange cloud in front of this panel&apos;s own hostname — edge SSL, CDN and DDoS
              protection. Off, Cloudflare only answers DNS and traffic reaches this server directly.
            </p>
          </div>
          {!snap?.configured ? (
            <span className="badge badge-ember">not configured</span>
          ) : state?.state === "proxied" ? (
            <span className="badge badge-ok">proxied</span>
          ) : state?.state === "dns-only" ? (
            <span className="badge badge-stopped">DNS only</span>
          ) : (
            <span className="badge badge-ember">no record</span>
          )}
        </div>

        {!snap?.configured ? (
          <p className="mt-4 text-sm text-muted">
            Save <code className="code">CLOUDFLARE_API_TOKEN</code> and{" "}
            <code className="code">CLOUDFLARE_ZONE_ID</code> on the{" "}
            <a className="underline" href="/admin/integrations">
              Cloudflare card in Admin → Integrations
            </a>
            . The token needs <strong>Zone → DNS → Edit</strong> to manage the proxy and{" "}
            <strong>Zone → Zone Settings → Edit</strong> to change the SSL mode below.
          </p>
        ) : (
          <>
            <dl className="mt-4 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
              <div className="flex justify-between gap-3">
                <dt className="text-muted">Hostname</dt>
                <dd className="truncate font-mono text-xs">{snap.host || "—"}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted">Zone</dt>
                <dd>{snap.zoneName ?? "—"}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted">Zone status</dt>
                <dd>{snap.zoneStatus ?? "—"}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted">SSL/TLS mode</dt>
                <dd>{snap.sslLabel}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted">This server&apos;s public IP</dt>
                <dd className="font-mono text-xs">{snap.originIp ?? "not set"}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted">Record</dt>
                <dd className="font-mono text-xs">
                  {record ? `${record.type} ${record.name}` : "none found"}
                </dd>
              </div>
            </dl>

            {record ? (
              <div className="mt-4 rounded-xl border border-edge bg-raised p-4 text-sm">
                <div className="flex flex-wrap items-center gap-x-6 gap-y-1">
                  <span className="font-mono text-xs">
                    {record.type} → {record.content || "—"}
                  </span>
                  <span className="text-muted">TTL {ttlLabel(record.ttl)}</span>
                  <span className={`badge ${record.proxied ? "badge-ok" : "badge-stopped"}`}>
                    {record.proxied ? "proxied" : "DNS only"}
                  </span>
                  {snap.originMatches === false ? (
                    <span className="badge badge-ember">
                      does not point at this server
                    </span>
                  ) : null}
                </div>
                {snap.originMatches === false && snap.originIp ? (
                  <p className="mt-2 text-xs text-muted">
                    The record answers with <code className="code">{record.content}</code> but this
                    server&apos;s configured address is <code className="code">{snap.originIp}</code>{" "}
                    — visitors reach that address, not this box. Update the record in Cloudflare, or
                    correct the public IP in the install settings.
                  </p>
                ) : null}
              </div>
            ) : null}

            {isIpLiteral(snap.host) ? (
              <p className="mt-4 text-sm text-muted">
                This panel is being reached by IP address. Open it on its domain name to manage the
                record that serves it.
              </p>
            ) : null}

            {state?.state === "not-proxiable" ? (
              <p className="mt-4 text-sm text-muted">
                Cloudflare does not proxy <strong>{state.record.type}</strong> records, so the orange
                cloud cannot be switched for <code className="code">{state.record.name}</code>.
              </p>
            ) : null}

            <div className="mt-5 flex flex-wrap items-center gap-2">
              {snap.canEnable || snap.canDisable ? (
                <button
                  className="btn btn-primary"
                  disabled={busy !== null}
                  onClick={() => act("set-proxy", { proxied: !snap.canDisable })}
                >
                  {busy === "set-proxy"
                    ? "Applying…"
                    : snap.canDisable
                      ? "Turn proxy off"
                      : "Enable Cloudflare proxy"}
                </button>
              ) : null}
              <button
                className="btn btn-ghost"
                disabled={busy !== null}
                onClick={() => act("refresh")}
              >
                {busy === "refresh" ? "Checking…" : "Refresh"}
              </button>
              {record ? (
                <span className="text-xs text-muted">
                  Changes apply at Cloudflare within a few seconds.
                </span>
              ) : null}
            </div>
          </>
        )}
      </div>

      {/* The record has to exist before the orange cloud can be on it. */}
      {snap?.configured && state?.state === "no-record" && !isIpLiteral(snap.host) && !error ? (
        <div className="card p-6">
          <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="📝" />Create the record</h2>
          <p className="mt-1 text-sm text-muted">
            <code className="code">{snap.host}</code> has no record in{" "}
            <code className="code">{snap.zoneName}</code> yet. This creates an{" "}
            <strong>proxied</strong> record pointing at this server, so visitors reach it through
            Cloudflare.
          </p>
          <div className="mt-4 flex flex-wrap items-end gap-3">
            <div className="min-w-[14rem] flex-1">
              <Field label="This server's public address" hint="An A (IPv4) or AAAA (IPv6) record is created.">
                <input
                  className="input font-mono"
                  value={ip}
                  onChange={(e) => setIp(e.target.value)}
                  placeholder="203.0.113.10"
                  spellCheck={false}
                />
              </Field>
            </div>
            <button
              className="btn btn-primary"
              disabled={busy !== null || !isIpLiteral(ip)}
              onClick={() => act("create", { ip: ip.trim() })}
            >
              {busy === "create" ? "Creating…" : "Create proxied record"}
            </button>
          </div>
        </div>
      ) : null}

      {snap?.configured && state?.state !== "no-zone" ? (
        <div className="card p-6">
          <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="🔒" />SSL/TLS mode</h2>
          <p className="mt-1 text-sm text-muted">
            How Cloudflare talks to this panel. Anything other than <strong>Full</strong> or{" "}
            <strong>Full (strict)</strong> leaves the origin on plain HTTP, which this app&apos;s
            secure session cookies cannot survive.
          </p>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            {SSL_MODES.map((option) => (
              <label
                key={option.id}
                className={`card cursor-pointer p-4 transition ${
                  mode === option.id ? "!border-ember bg-ember/5" : "hover:border-edge-strong"
                }`}
              >
                <span className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="cf-ssl-mode"
                    className="h-4 w-4 accent-[#ff6a1a]"
                    checked={mode === option.id}
                    onChange={() => setMode(option.id)}
                  />
                  <span className="font-semibold">{option.label}</span>
                  {snap.sslMode === option.id ? (
                    <span className="badge badge-stopped">current</span>
                  ) : null}
                </span>
                <span className="mt-1 block text-xs text-muted">{option.note}</span>
              </label>
            ))}
          </div>
          <div className="mt-4 flex items-center gap-3">
            <button
              className="btn btn-primary"
              disabled={busy !== null || mode === snap.sslMode}
              onClick={() => act("set-ssl", { mode })}
            >
              {busy === "set-ssl" ? "Saving…" : "Save SSL mode"}
            </button>
            {snap.sslMode === null ? (
              <span className="text-xs text-muted">
                The current mode could not be read — the token needs Zone → Zone Settings → Read.
              </span>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
