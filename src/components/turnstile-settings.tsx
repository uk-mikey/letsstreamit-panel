"use client";

import { useEffect, useState } from "react";
import { Alert, Field } from "@/components/ui";
import { HeadingIcon } from "@/components/heading-icon";
import { sourceLabel, type KeySource } from "@/lib/turnstile-shared";

type Status = {
  siteKey: string;
  secretSet: boolean;
  enabled: boolean;
  configured: boolean;
  halfConfigured: boolean;
  envLocked: boolean;
  source: { siteKey: KeySource; secretKey: KeySource };
};

type TestResult = { ok: boolean; status: string; message: string; codes: string[] };

/**
 * Admin → Server settings → Turnstile.
 *
 * Two things shape this panel:
 *
 *   * the **secret is never displayed** — not masked either, so there is nothing
 *     to leak from a screenshot or a shared screen. The panel only ever reports
 *     whether one is set, and says where the values in force come from;
 *   * the **test button probes the effective secret**, not the one just typed,
 *     because that is the configuration sign-in will actually use.
 */
export function TurnstileSettings() {
  const [status, setStatus] = useState<Status | null>(null);
  const [siteKeyInput, setSiteKeyInput] = useState("");
  const [secretInput, setSecretInput] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [test, setTest] = useState<TestResult | null>(null);
  const [loading, setLoading] = useState(true);

  // Inline async IIFE: every state update lands after its `await`, so nothing is
  // set synchronously while React is still on the first render.
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await fetch("/api/admin/turnstile", { cache: "no-store" });
        const data = await res.json();
        if (!alive) return;
        if (!res.ok) setError(data.error || "Could not read the Turnstile settings.");
        else {
          setStatus(data);
          setSiteKeyInput(data.siteKey || "");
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
    if (action !== "test") setTest(null);
    try {
      const res = await fetch("/api/admin/turnstile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...extra }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "That change did not go through.");
        return;
      }
      setStatus(data);
      setWarnings(Array.isArray(data.warnings) ? data.warnings : []);
      if (action === "clear") {
        setSiteKeyInput(data.siteKey || "");
        setSecretInput("");
      }
      if (action === "save") setSecretInput("");
      if (action === "test") setTest({ ok: !!data.ok, status: data.status, message: data.message, codes: data.codes || [] });
      else setOk(data.message || "Saved.");
    } catch {
      setError("Network error — the change may not have been saved.");
    }
    setBusy(null);
  }

  if (loading) {
    return (
      <div className="card p-6">
        <p className="text-sm text-muted">Reading the Turnstile settings…</p>
      </div>
    );
  }

  const badge = !status?.enabled
    ? { cls: "badge badge-stopped", text: "off" }
    : status.configured
      ? { cls: "badge badge-ok", text: "enforced" }
      : { cls: "badge badge-ember", text: "widget only" };

  return (
    <div className="space-y-6">
      {error ? <Alert>{error}</Alert> : null}
      {ok ? <Alert kind="ok">{ok}</Alert> : null}
      {warnings.map((w) => (
        <Alert key={w}>{w}</Alert>
      ))}

      <div className="card p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="🛡️" />Cloudflare Turnstile</h2>
            <p className="mt-1 text-sm text-muted">
              The anti-bot check on the sign-in and sign-up forms. Off by default: with no keys
              there is no widget and no token required.
            </p>
          </div>
          <span className={badge.cls}>{badge.text}</span>
        </div>

        <dl className="mt-4 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          <div className="flex justify-between gap-3">
            <dt className="text-muted">Site key</dt>
            <dd className="truncate font-mono text-xs">{status?.siteKey || "not set"}</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-muted">Secret key</dt>
            <dd>{status?.secretSet ? "set (never displayed)" : "not set"}</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-muted">Site key from</dt>
            <dd>{sourceLabel(status?.source.siteKey ?? "none")}</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-muted">Secret key from</dt>
            <dd>{sourceLabel(status?.source.secretKey ?? "none")}</dd>
          </div>
        </dl>

        {status?.halfConfigured ? (
          <p className="mt-4 text-sm text-muted">
            Only a site key is set, so the widget is drawn but nothing verifies it — that is worse
            than being off, because it looks protected. Add the secret key, or remove the keys.
          </p>
        ) : null}

        {status?.envLocked ? (
          <p className="mt-4 text-sm text-muted">
            An environment variable is overriding a value saved here. The panel is still shown, but
            changing it will not take effect until{" "}
            <code className="code">NEXT_PUBLIC_TURNSTILE_SITE_KEY</code> /{" "}
            <code className="code">TURNSTILE_SECRET_KEY</code> are unset.
          </p>
        ) : null}
      </div>

      <form
        className="card p-6"
        onSubmit={(e) => {
          e.preventDefault();
          void act("save", { siteKey: siteKeyInput, secretKey: secretInput });
        }}
      >
        <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="🔑" />Keys</h2>
        <p className="mt-1 text-sm text-muted">
          From the Cloudflare dashboard → Turnstile → your widget. The site key is public; the
          secret key is only ever sent to Cloudflare from this server.
        </p>

        <div className="mt-4 space-y-3">
          <Field label="Site key" hint="Rendered into the page and visible to visitors.">
            <input
              className="input font-mono"
              value={siteKeyInput}
              onChange={(e) => setSiteKeyInput(e.target.value)}
              placeholder="0x4AAAAAAA…"
              spellCheck={false}
              autoComplete="off"
            />
          </Field>
          <Field
            label="Secret key"
            hint={
              status?.secretSet
                ? "A secret is already saved — leave this empty to keep it, or paste a new one to replace it."
                : "Server-side only. Never exposed to the browser."
            }
          >
            <input
              className="input font-mono"
              type="password"
              value={secretInput}
              onChange={(e) => setSecretInput(e.target.value)}
              placeholder={status?.secretSet ? "Saved — enter to replace" : "Paste your Secret Key"}
              spellCheck={false}
              autoComplete="off"
            />
          </Field>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button
            className="btn btn-primary"
            disabled={busy !== null || (!siteKeyInput.trim() && !secretInput.trim())}
          >
            {busy === "save" ? "Saving…" : "Save keys"}
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            disabled={busy !== null || (!status?.enabled && !status?.secretSet)}
            onClick={() => {
              if (confirm("Remove the saved Turnstile keys? The check turns off again.")) {
                void act("clear");
              }
            }}
          >
            {busy === "clear" ? "Removing…" : "Remove keys"}
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            disabled={busy !== null || !status?.secretSet}
            onClick={() => void act("test")}
          >
            {busy === "test" ? "Checking with Cloudflare…" : "Test keys"}
          </button>
          <span className="text-xs text-muted">
            Test asks Cloudflare to verify a deliberately invalid token, which is how a wrong
            secret is told apart from a working one.
          </span>
        </div>

        {test ? (
          <div className="mt-4">
            {test.ok ? (
              <Alert kind="ok">
                {test.message}
                {test.codes.length ? ` (${test.codes.join(", ")})` : ""}
              </Alert>
            ) : (
              <Alert>
                {test.message}
                {test.codes.length ? ` (${test.codes.join(", ")})` : ""}
              </Alert>
            )}
          </div>
        ) : null}
      </form>

      <div className="card p-6">
        <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="📝" />Notes</h2>
        <ul className="mt-3 space-y-2 text-sm text-muted">
          <li>
            The widget appears on <strong>sign-in</strong> and <strong>sign-up</strong> only, before
            any password is hashed, so a rejected request cannot be used to discover which emails
            have accounts.
          </li>
          <li>
            Add this panel&apos;s hostname to the widget&apos;s <strong>allowed hostnames</strong> in
            the Cloudflare dashboard, or the widget will refuse to render here.
          </li>
          <li>
            Cloudflare publishes <strong>test keys</strong> that always pass (<code className="code">1x…</code>
            ) or always fail (<code className="code">2x…</code>) — handy for rehearsing a rollout
            without touching real visitors. Replace them before going live.
          </li>
          <li>
            Environment variables win over the values saved here, so an install provisioned with{" "}
            <code className="code">TURNSTILE_SECRET_KEY</code> keeps that secret in the environment
            rather than in the database.
          </li>
        </ul>
      </div>
    </div>
  );
}
