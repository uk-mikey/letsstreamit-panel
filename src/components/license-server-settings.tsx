"use client";

import { useState } from "react";
import Link from "next/link";
import { Alert, Field } from "@/components/ui";
import { HeadingIcon } from "@/components/heading-icon";
import type { LicenseServerStatus, LicenseVerification } from "@/lib/license-server";

/**
 * Admin → Server settings → Licence server.
 *
 * The connection this panel uses to issue customer keys: the base URL, the
 * product id and the write token. All three live in this panel's own `settings`
 * table, so a self-hosted install needs no environment variable and no external
 * control plane.
 *
 * The token is write-only — it is never part of the status document, so the
 * field starts empty every time and a blank save keeps whatever is stored.
 * `Remove saved token` is the deliberate clear.
 */
export function LicenseServerSettings({
  initial,
  urlLocked = false,
}: {
  initial: LicenseServerStatus;
  /** True while an activated panel licence fixes the server URL. */
  urlLocked?: boolean;
}) {
  const [config, setConfig] = useState<LicenseServerStatus>(initial);
  const [url, setUrl] = useState(initial.savedUrl);
  const [productId, setProductId] = useState(String(initial.productId));
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState<"save" | "remove" | "verify" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [verification, setVerification] = useState<LicenseVerification | null>(null);

  function apply(next: LicenseServerStatus) {
    setConfig(next);
    setUrl(next.savedUrl);
    setProductId(String(next.productId));
    setToken("");
    setVerification(null);
  }

  async function send(body: Record<string, unknown>, action: "save" | "remove") {
    setBusy(action);
    setError(null);
    setOk(null);
    try {
      const res = await fetch("/api/admin/license", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || "The licence server settings could not be saved.");
        return;
      }
      if (data.config) apply(data.config as LicenseServerStatus);
      setOk(data.message || "Saved.");
    } catch {
      setError("Network error — the settings may not have been saved.");
    } finally {
      setBusy(null);
    }
  }

  function save(e: React.FormEvent) {
    e.preventDefault();
    void send(
      { url: url.trim(), productId, token: token.trim() || undefined },
      "save"
    );
  }

  /**
   * Check the saved token without creating anything. The API does one
   * authenticated GET and answers with a status sentence; a rejected key is
   * caught here rather than after a customer form has been filled in.
   */
  async function verify() {
    setBusy("verify");
    setError(null);
    setOk(null);
    setVerification(null);
    try {
      const res = await fetch("/api/admin/license", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "verify" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || "The token could not be verified.");
        return;
      }
      setVerification(data.verification as LicenseVerification);
    } catch {
      setError("Network error — the token was not verified.");
    } finally {
      setBusy(null);
    }
  }

  function removeToken() {
    if (
      !window.confirm(
        "Remove the saved licence server token? Issuing keys stops until another one is saved."
      )
    ) {
      return;
    }
    void send({ clearToken: true }, "remove");
  }

  return (
    <section id="licence" className="card scroll-mt-24 p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-bold">
            <HeadingIcon icon="🔑" />
            Licence server
          </h2>
          <p className="mt-1 max-w-2xl text-sm text-muted">
            Where this panel issues customer licence keys from. The write token is kept in
            this panel&apos;s own database — the browser is never sent it, and the panel
            keeps no copy of a key it issues.
          </p>
        </div>
        <span className={`badge ${config.configured ? "badge-ok" : "badge-ember"}`}>
          {config.configured ? "configured" : "not configured"}
        </span>
      </div>

      <p className="mt-3 text-xs text-muted">
        In force: <code className="font-mono">{config.url}</code> · product{" "}
        {config.productId}
      </p>

      <form onSubmit={save} className="mt-4 space-y-4">
        <Field
          label="API base URL"
          hint={
            urlLocked
              ? "Fixed by the licence on this panel. Remove the licence on the Licence page to change it."
              : "Leave empty for the built-in licence server. The panel calls this URL from the server, never from the browser."
          }
        >
          <input
            className="input"
            type="url"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder={config.defaultUrl}
            value={url}
            readOnly={urlLocked}
            aria-readonly={urlLocked}
            disabled={busy !== null}
            onChange={(e) => setUrl(e.target.value)}
          />
        </Field>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="Product id"
            hint="The product these keys belong to on the licence server."
          >
            <input
              className="input"
              type="number"
              min={1}
              max={1000000}
              step={1}
              inputMode="numeric"
              value={productId}
              disabled={busy !== null}
              onChange={(e) => setProductId(e.target.value)}
            />
          </Field>

          <Field
            label="Write token"
            hint="A write-role key (lsk_…). Stored in this panel's database and never shown again; leave empty to keep the saved one."
          >
            <input
              className="input"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder={
                config.tokenSet ? "Saved — enter to replace" : "Paste the lsk_… write key"
              }
              value={token}
              disabled={busy !== null}
              onChange={(e) => {
                setToken(e.target.value);
                setVerification(null);
              }}
            />
          </Field>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button className="btn btn-primary" disabled={busy !== null}>
            {busy === "save" ? "Saving…" : "Save licence settings"}
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            disabled={busy !== null || !config.tokenSet || token.trim() !== ""}
            title={token.trim() ? "Save the new token before verifying it." : undefined}
            onClick={() => void verify()}
          >
            {busy === "verify" ? "Verifying…" : "Verify saved token"}
          </button>
          {config.tokenSource === "settings" ? (
            <button
              type="button"
              className="btn btn-ghost"
              disabled={busy !== null}
              onClick={removeToken}
            >
              {busy === "remove" ? "Removing…" : "Remove saved token"}
            </button>
          ) : null}
          {ok ? <span className="text-sm text-[#57d98a]">{ok}</span> : null}
          {token.trim() ? (
            <span className="text-xs text-muted">
              Save the new token before verifying it.
            </span>
          ) : null}
        </div>
      </form>

      {error ? (
        <div className="mt-3">
          <Alert>{error}</Alert>
        </div>
      ) : null}

      {verification ? (
        verification.status === "verified" ? (
          <p className="mt-3 text-sm text-[#57d98a]">{verification.message}</p>
        ) : verification.status === "rejected" ? (
          <div className="mt-3">
            <Alert>{verification.message}</Alert>
          </div>
        ) : (
          <p className="mt-3 text-xs text-[#e0a33c]">{verification.message}</p>
        )
      ) : null}

      <p className="mt-3 text-xs text-muted">
        Verify sends a read-only request and creates nothing. If this server has no
        read-only licence check, the first issue is the real test — a rejected key stops
        that request before a licence is created.
      </p>

      <p className="mt-4 text-xs text-muted">
        The licence card on{" "}
        <Link href="/admin#licence" className="underline">
          System overview
        </Link>{" "}
        issues and suspends keys. Suspending a key is done by its licence id, which the
        server returns when the key is issued.
      </p>
    </section>
  );
}
