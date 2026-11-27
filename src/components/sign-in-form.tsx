"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { Alert, Field } from "@/components/ui";
import { TurnstileWidget } from "@/components/turnstile";
import { OAuthButtons } from "@/components/oauth-buttons";
import { oauthErrorMessage } from "@/lib/oauth-messages";
import type { ProviderOption } from "@/lib/oauth-providers";

/**
 * Sign-in, in one or two steps. With two-factor on, the first step returns
 * `totpRequired` instead of a session and the form swaps to a six-digit code
 * prompt — no session exists until `/api/auth/totp` accepts the code.
 *
 * A social sign-in arrives through the same two steps: the OAuth callback sets
 * the challenge cookie and sends the browser here with `totp=1`, so the code
 * prompt is what the form opens on. A social sign-in that failed comes back
 * with `error=<code>` and the message is shown in place of the form's own.
 */
export function SignInForm({ siteKey, providers }: { siteKey: string; providers: ProviderOption[] }) {
  const router = useRouter();
  const params = useSearchParams();
  const next = params.get("next") || "/dashboard";
  const resumeSecondFactor = params.get("totp") === "1";
  const oauthFailure = oauthErrorMessage(params.get("error"));
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<"credentials" | "totp">(resumeSecondFactor ? "totp" : "credentials");
  const [token, setToken] = useState<string | null>(null);
  const [resetSignal, setResetSignal] = useState(0);
  const [error, setError] = useState<string | null>(oauthFailure);
  const [busy, setBusy] = useState(false);

  function backToPassword(message: string) {
    setError(message);
    setStep("credentials");
    setCode("");
    setBusy(false);
  }

  /**
   * Shared by both steps: prove the browser KEPT the session cookie before
   * navigating, otherwise the auth gate bounces straight back here with no
   * explanation (cookies can be refused in an embedded preview iframe).
   */
  async function finish(role: string) {
    let status = 0;
    try {
      const chk = await fetch("/api/account", { signal: AbortSignal.timeout(10_000) });
      status = chk.status;
    } catch {
      status = -1;
    }
    if (status !== 200) {
      setError(
        status === 401
          ? "Sign-in worked, but your browser did not keep the session cookie. Allow cookies for this page (an embedded preview may block them) or open the app in its own tab, then try again."
          : "Sign-in could not be verified — check your connection and try again."
      );
      setBusy(false);
      setToken(null);
      setResetSignal((n) => n + 1);
      return;
    }
    // Same-app destinations only — `next` comes straight from the URL.
    const dest = next.startsWith("/") && !next.startsWith("//") ? next : "/dashboard";
    const target = role === "admin" && dest === "/dashboard" ? "/admin" : dest;
    router.push(target);
  }

  function fail() {
    setBusy(false);
    // Turnstile tokens are single-use — force a fresh challenge.
    setToken(null);
    setResetSignal((n) => n + 1);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (siteKey && !token) {
      setError("Please complete the anti-bot check.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/sign-in", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: identifier, password, turnstileToken: token }),
        // A stalled server must not leave the button on "Signing in…" forever.
        signal: AbortSignal.timeout(20_000),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Sign-in failed.");
        fail();
        return;
      }
      if (data.totpRequired) {
        // The password was right; now the second factor. Keep the password out
        // of state — nothing needs it again, and the challenge cookie is what
        // proves the first step.
        setPassword("");
        setStep("totp");
        setCode("");
        setBusy(false);
        return;
      }
      await finish(data.role);
    } catch (err) {
      const timedOut = err instanceof DOMException && err.name === "TimeoutError";
      setError(
        timedOut
          ? "The server took too long to respond. Please try again."
          : "Network error — try again."
      );
      fail();
    }
  }

  async function submitCode(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/totp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
        signal: AbortSignal.timeout(20_000),
      });
      const data = await res.json();
      if (!res.ok) {
        if (data.expired) {
          backToPassword(data.error || "That sign-in attempt expired. Enter your password again.");
          return;
        }
        setError(data.error || "That code did not work.");
        setCode("");
        setBusy(false);
        return;
      }
      await finish(data.role);
    } catch (err) {
      const timedOut = err instanceof DOMException && err.name === "TimeoutError";
      setError(
        timedOut
          ? "The server took too long to respond. Please try again."
          : "Network error — try again."
      );
      setBusy(false);
    }
  }

  if (step === "totp") {
    return (
      <div className="card p-7">
        <h1 className="text-2xl font-bold">Two-factor code</h1>
        <p className="mt-1 text-sm text-muted">
          Enter the six-digit code from your authenticator app. A recovery code works here too.
        </p>
        <form onSubmit={submitCode} className="mt-6 space-y-4">
          {error ? <Alert>{error}</Alert> : null}
          <Field label="Code">
            <input
              className="input font-mono tracking-[0.3em]"
              inputMode="numeric"
              autoComplete="one-time-code"
              autoFocus
              required
              maxLength={16}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="123456"
            />
          </Field>
          <button className="btn btn-primary w-full !py-2.5" disabled={busy || code.trim().length < 6}>
            {busy ? "Checking…" : "Verify and sign in"}
          </button>
        </form>
        <div className="mt-4 flex items-center justify-between text-sm">
          <button
            type="button"
            className="text-muted hover:text-foreground"
            onClick={() => backToPassword("")}
          >
            ← Use a different account
          </button>
          <Link href="/auth/forgot-password" className="text-ember hover:underline">
            Forgot password?
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="card p-7">
      <h1 className="text-2xl font-bold">Welcome back</h1>
      <p className="mt-1 text-sm text-muted">
        Sign in with your email or username to manage your stations.
      </p>

      <form onSubmit={submit} className="mt-6 space-y-4">
        {error ? <Alert>{error}</Alert> : null}
        <Field label="Email or username">
          <input
            className="input"
            type="text"
            autoComplete="username"
            required
            value={identifier}
            onChange={(e) => setIdentifier(e.target.value)}
            placeholder="you@example.com or Admin"
          />
        </Field>
        <Field label="Password">
          <input
            className="input"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="••••••••••"
          />
        </Field>
        {siteKey ? (
          <TurnstileWidget siteKey={siteKey} onToken={setToken} resetSignal={resetSignal} />
        ) : null}
        <button className="btn btn-primary w-full !py-2.5" disabled={busy}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </form>

      <OAuthButtons providers={providers} next={params.get("next")} />

      <div className="mt-4 flex items-center justify-between text-sm">
        <Link href="/auth/forgot-password" className="text-ember hover:underline">
          Forgot password?
        </Link>
        <Link href="/auth/sign-up" className="text-muted hover:text-foreground">
          Create account →
        </Link>
      </div>
    </div>
  );
}
