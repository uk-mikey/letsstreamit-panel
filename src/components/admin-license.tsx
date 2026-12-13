"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { Alert, CopyButton, Field } from "@/components/ui";
import { HeadingIcon } from "@/components/heading-icon";
import type {
  IssuedLicense,
  LicenseIssueDefaults,
  LicenseServerStatus,
} from "@/lib/license-server";

/**
 * The licence card on Admin → System overview.
 *
 * Issue a customer key through the licence server (the server creates or reuses
 * the customer by email, stores the key, and emails it), or suspend a key by its
 * licence id. Two things shape the card:
 *
 *   - **the key is shown once.** The panel never stores it and the server keeps
 *     only a hash, so this render is the only chance to copy it. The email is a
 *     convenience, not a guarantee: a failed send still leaves a usable key here.
 *   - **a retry can double-issue.** The issue call waits for the server's SMTP
 *     delivery, so a timeout does not mean nothing happened. The error says so
 *     rather than inviting a second click.
 */
export function AdminLicense({
  initial,
  licence,
}: {
  initial: LicenseServerStatus;
  licence: LicenseIssueDefaults;
}) {
  // An activated panel licence fills the customer fields in, and fixes the tier
  // and the server URL: the two that must not move while the licence is active.
  const [name, setName] = useState(licence.customerName ?? "");
  const [email, setEmail] = useState(licence.customerEmail ?? "");
  const [days, setDays] = useState("365");
  const [activations, setActivations] = useState("3");
  const [tier, setTier] = useState(licence.tier ?? "pro");
  const tierLocked = Boolean(licence.tier);
  const serverUrl = licence.urlLocked && licence.server ? licence.server : initial.url;
  const [sendEmail, setSendEmail] = useState(true);
  const [busy, setBusy] = useState(false);
  const [suspendBusy, setSuspendBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [issued, setIssued] = useState<IssuedLicense | null>(null);
  const [suspendId, setSuspendId] = useState("");

  async function issue(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/admin/license", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "issue",
          customerName: name,
          customerEmail: email,
          durationDays: Number(days),
          maxActivations: Number(activations),
          tier,
          sendEmail,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || "The licence could not be issued.");
        return;
      }
      setIssued(data.license as IssuedLicense);
      setName(licence.customerName ?? "");
      setEmail(licence.customerEmail ?? "");
    } catch {
      setError(
        "Network error — the licence may already have been issued. Check the licence server before trying again."
      );
    } finally {
      setBusy(false);
    }
  }

  async function suspend(id: string) {
    const clean = id.trim();
    if (!clean) return;
    if (!window.confirm(`Suspend licence ${clean}? The customer's key stops working.`)) {
      return;
    }
    setSuspendBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/admin/license", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "suspend", licenseId: clean }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || "The licence could not be suspended.");
        return;
      }
      const done = String(data.licenseId || clean);
      setNotice(`Licence ${done} suspended.`);
      setIssued((current) => (current && current.licenseId === clean ? null : current));
      setSuspendId("");
    } catch {
      setError("Network error — the licence may not have been suspended.");
    } finally {
      setSuspendBusy(false);
    }
  }

  function suspendById(e: FormEvent) {
    e.preventDefault();
    void suspend(suspendId);
  }

  return (
    <section id="licence" className="card scroll-mt-24 p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-bold">
            <HeadingIcon icon="🔑" />
            Licences
          </h2>
          <p className="mt-1 max-w-3xl text-sm text-muted">
            Issue a customer key on the licence server, or suspend one by its id. The key
            is shown once here and emailed by the licence server; the panel keeps no copy.
            AI and Red5 Pro need a key with the <code className="font-mono">pro</code> tier.
          </p>
        </div>
        <span className={`badge ${initial.configured ? "badge-ok" : "badge-ember"}`}>
          {initial.configured ? "configured" : "not configured"}
        </span>
      </div>

      {!initial.configured ? (
        <div className="mt-4">
          <Alert>
            The licence server token is not configured, so no key can be issued.{" "}
            <Link href="/admin/settings#licence" className="underline">
              Add it in Server settings → Licence server
            </Link>
            .
          </Alert>
        </div>
      ) : (
        <>
          <p className="mt-3 text-xs text-muted">
            Server <code className="font-mono">{initial.url}</code> · product{" "}
            {initial.productId}
          </p>

          {licence.urlLocked ? (
            <p className="mt-3 text-xs text-muted">
              Filled from the licence on this panel. The tier and the server URL stay
              fixed while it is active.
            </p>
          ) : null}

          <form onSubmit={issue} className="mt-4 space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Customer name">
                <input
                  className="input"
                  required
                  maxLength={120}
                  autoComplete="off"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </Field>
              <Field
                label="Customer email"
                hint="The server reuses a customer that already has this address."
              >
                <input
                  className="input"
                  type="email"
                  required
                  maxLength={200}
                  autoComplete="off"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </Field>
              <Field label="Duration (days)" hint="365 is one year.">
                <input
                  className="input"
                  type="number"
                  required
                  min={1}
                  max={3650}
                  step={1}
                  inputMode="numeric"
                  value={days}
                  onChange={(e) => setDays(e.target.value)}
                />
              </Field>
              <Field label="Activations" hint="How many installs may use the key.">
                <input
                  className="input"
                  type="number"
                  required
                  min={1}
                  max={100}
                  step={1}
                  inputMode="numeric"
                  value={activations}
                  onChange={(e) => setActivations(e.target.value)}
                />
              </Field>
              <Field
                label="Tier"
                hint={
                  tierLocked
                    ? "Fixed by the licence on this panel. It is saved as entitlements.tier."
                    : "Saved on the licence as entitlements.tier. AI and Red5 Pro need pro."
                }
              >
                <input
                  className="input"
                  required
                  maxLength={40}
                  autoComplete="off"
                  spellCheck={false}
                  pattern="[A-Za-z0-9._\-]{1,40}"
                  value={tier}
                  readOnly={tierLocked}
                  aria-readonly={tierLocked}
                  onChange={(e) => setTier(e.target.value)}
                />
              </Field>
              <Field
                label="Server licence URL"
                hint={
                  licence.urlLocked
                    ? "Fixed by the licence on this panel. Remove the licence to change it."
                    : "Set in Server settings → Licence server."
                }
              >
                <input
                  className="input"
                  type="url"
                  readOnly
                  aria-readonly
                  value={serverUrl}
                />
              </Field>
              <label className="flex items-start gap-2 self-end pb-1 text-sm">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={sendEmail}
                  onChange={(e) => setSendEmail(e.target.checked)}
                />
                <span>
                  Email the key to the customer
                  <span className="block text-xs text-muted">
                    Sent by the licence server, not by the panel&apos;s SMTP settings.
                  </span>
                </span>
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <button className="btn btn-primary" disabled={busy}>
                {busy ? "Issuing…" : "Issue licence"}
              </button>
              {issued ? (
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={busy}
                  onClick={() => setIssued(null)}
                >
                  Clear result
                </button>
              ) : null}
            </div>
          </form>

          {error ? (
            <div className="mt-3">
              <Alert>{error}</Alert>
            </div>
          ) : null}
          {notice ? <p className="mt-3 text-sm text-[#57d98a]">{notice}</p> : null}

          {issued ? (
            <div className="mt-4 rounded-xl border border-ok/40 bg-ok/5 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-semibold">Licence issued</p>
                <span className="badge badge-ok">new key</span>
              </div>
              <p className="mt-2 text-xs text-muted">
                Copy it now — the panel cannot show it again.
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <code className="min-w-0 break-all rounded-lg border border-edge bg-background px-3 py-2 font-mono text-sm">
                  {issued.key}
                </code>
                <CopyButton value={issued.key} label="Copy key" />
              </div>
              <p className="mt-3 text-sm">
                {issued.email.requested
                  ? issued.email.sent
                    ? `Emailed to ${issued.email.to}.`
                    : `The email failed${
                        issued.email.message ? `: ${issued.email.message}` : ""
                      }. Copy the key and send it yourself.`
                  : "No email was requested. Copy the key and send it yourself."}
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-3">
                {issued.licenseId ? (
                  <button
                    type="button"
                    className="btn btn-ghost !px-2 !py-1 !text-xs"
                    disabled={suspendBusy}
                    onClick={() => void suspend(issued.licenseId ?? "")}
                  >
                    Suspend this licence
                  </button>
                ) : null}
                {issued.licenseId ? (
                  <span className="text-xs text-muted">Licence id {issued.licenseId}</span>
                ) : null}
              </div>
            </div>
          ) : null}

          <details className="mt-5 rounded-xl border border-edge bg-raised/40 p-4">
            <summary className="cursor-pointer text-sm font-semibold">
              Suspend a licence by id
            </summary>
            <p className="mt-2 text-xs text-muted">
              For a key issued earlier. The id is the one the server returned when the key
              was created; suspending stops that key from working.
            </p>
            <form onSubmit={suspendById} className="mt-3 flex flex-wrap items-end gap-3">
              <div className="min-w-52 flex-1">
                <Field label="Licence id">
                  <input
                    className="input"
                    value={suspendId}
                    onChange={(e) => setSuspendId(e.target.value)}
                    placeholder="e.g. 42"
                    autoComplete="off"
                    spellCheck={false}
                  />
                </Field>
              </div>
              <button
                className="btn btn-ghost"
                disabled={suspendBusy || !suspendId.trim()}
              >
                {suspendBusy ? "Suspending…" : "Suspend licence"}
              </button>
            </form>
          </details>
        </>
      )}
    </section>
  );
}
