"use client";

import { useState } from "react";
import { Alert, Field } from "@/components/ui";
import { HeadingIcon } from "@/components/heading-icon";

export type TotpState = {
  enabled: boolean;
  confirmedAt: string | null;
  recoveryCodesLeft: number;
};

/**
 * Account → two-factor authentication.
 *
 * The secret and the recovery codes are shown exactly once, by design: the
 * server returns them from `begin`/`confirm` and never again. Everything else
 * here just reflects `totpStatus`.
 */
export function TotpCard({ initial }: { initial: TotpState }) {
  const [status, setStatus] = useState(initial);
  const [setup, setSetup] = useState<{ secret: string; uri: string; qr: string } | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [state, setState] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [copied, setCopied] = useState(false);

  async function post(payload: Record<string, unknown>, tag: string) {
    setBusy(tag);
    setState(null);
    try {
      const res = await fetch("/api/account/totp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        setState({ kind: "error", text: data.error || "That did not work." });
        return null;
      }
      return data as Record<string, unknown>;
    } catch {
      setState({ kind: "error", text: "Network error." });
      return null;
    } finally {
      setBusy(null);
    }
  }

  async function begin() {
    const data = await post({ action: "begin" }, "begin");
    if (!data) return;
    setCodes(null);
    setSetup({ secret: String(data.secret), uri: String(data.uri), qr: String(data.qr) });
  }

  async function confirm() {
    const data = await post({ action: "confirm", code }, "confirm");
    if (!data) return;
    const issued = Array.isArray(data.codes) ? (data.codes as string[]) : [];
    setSetup(null);
    setCode("");
    setCodes(issued);
    setStatus({ enabled: true, confirmedAt: new Date().toISOString(), recoveryCodesLeft: issued.length });
    setState({ kind: "ok", text: "Two-factor authentication is on." });
  }

  async function disable() {
    const data = await post({ action: "disable", password }, "disable");
    if (!data) return;
    setPassword("");
    setCodes(null);
    setStatus({ enabled: false, confirmedAt: null, recoveryCodesLeft: 0 });
    setState({ kind: "ok", text: "Two-factor authentication is off." });
  }

  async function copyCodes() {
    if (!codes) return;
    try {
      await navigator.clipboard.writeText(codes.join("\n"));
      setCopied(true);
    } catch {
      /* clipboard blocked — the codes are on screen to write down */
    }
  }

  return (
    <div className="card p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 font-bold">
          <HeadingIcon icon="🔐" />
          Two-factor authentication
        </h2>
        {status.enabled ? (
          <span className="badge badge-ok">On</span>
        ) : (
          <span className="badge badge-stopped">Off</span>
        )}
      </div>

      {state ? (
        <div className="mt-3">
          <Alert kind={state.kind}>{state.text}</Alert>
        </div>
      ) : null}

      {/* Recovery codes, shown once, right after setup. */}
      {codes ? (
        <div className="mt-4 rounded-lg border border-ember/50 bg-ember/5 p-4">
          <div className="font-semibold text-ember">Save your recovery codes now</div>
          <p className="mt-1 text-sm text-muted">
            These are shown once and each can be used instead of a code from your app if you lose
            your phone. Store them somewhere safe — they are the only way back in on your own.
          </p>
          <div className="mt-3 grid grid-cols-2 gap-2 font-mono text-xs sm:grid-cols-2">
            {codes.map((c) => (
              <span key={c} className="rounded border border-edge bg-raised px-2 py-1 tracking-wider">
                {c}
              </span>
            ))}
          </div>
          <button type="button" className="btn btn-ghost mt-3 !py-1.5 !text-sm" onClick={copyCodes}>
            {copied ? "Copied" : "Copy all codes"}
          </button>
        </div>
      ) : null}

      {setup ? (
        <div className="mt-4 space-y-4">
          <p className="text-sm text-muted">
            Scan this with your authenticator app (Google Authenticator, Authy, 1Password, Aegis…),
            or type the secret in by hand. Then enter the six-digit code it shows to switch it on.
          </p>
          <div className="flex flex-wrap items-start gap-4">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={setup.qr}
              alt="Two-factor setup QR code"
              width={220}
              height={220}
              className="rounded-lg border border-edge bg-white p-2"
            />
            <div className="min-w-0 space-y-2">
              <div className="text-xs font-semibold uppercase tracking-wide text-muted">Secret</div>
              <code className="code block break-all">{setup.secret}</code>
              <p className="text-xs text-muted">
                Treat this like a password until you have confirmed a code — it plus your password is
                enough to sign in.
              </p>
            </div>
          </div>
          <Field label="Six-digit code" hint="Or a recovery code, once setup is complete.">
            <input
              className="input font-mono tracking-widest"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={16}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="123456"
            />
          </Field>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="btn btn-primary !py-1.5 !text-sm"
              disabled={busy !== null || code.trim().length < 6}
              onClick={confirm}
            >
              {busy === "confirm" ? "Verifying…" : "Verify and turn on"}
            </button>
            <button
              type="button"
              className="btn btn-ghost !py-1.5 !text-sm"
              disabled={busy !== null}
              onClick={() => {
                setSetup(null);
                setCode("");
                setState(null);
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : null}

      {!setup && !codes ? (
        status.enabled ? (
          <div className="mt-4 space-y-4">
            <p className="text-sm text-muted">
              Sign-in asks for a code from your authenticator app after your password.
              {status.recoveryCodesLeft > 0
                ? ` You have ${status.recoveryCodesLeft} recovery code${status.recoveryCodesLeft === 1 ? "" : "s"} left.`
                : " You have no recovery codes left — turn two-factor off and on again to get a new set."}
            </p>
            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                disable();
              }}
            >
              <Field label="Current password" hint="Required — this weakens your account, so confirm it is you.">
                <input
                  className="input"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </Field>
              <button className="btn btn-danger !py-1.5 !text-sm" disabled={busy !== null || !password}>
                {busy === "disable" ? "Turning off…" : "Turn off two-factor"}
              </button>
            </form>
          </div>
        ) : (
          <div className="mt-4 space-y-3">
            <p className="text-sm text-muted">
              Add a second step to sign-in: after your password, the panel asks for a six-digit code
              from an authenticator app. You also get ten single-use recovery codes for when your
              phone is not to hand.
            </p>
            <button type="button" className="btn btn-primary !py-1.5 !text-sm" disabled={busy !== null} onClick={begin}>
              {busy === "begin" ? "Preparing…" : "Set up two-factor"}
            </button>
          </div>
        )
      ) : null}
    </div>
  );
}
