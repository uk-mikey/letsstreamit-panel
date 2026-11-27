"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert, Field } from "@/components/ui";
import { TurnstileWidget } from "@/components/turnstile";
import { OAuthButtons } from "@/components/oauth-buttons";
import type { ProviderOption } from "@/lib/oauth-providers";

/**
 * Creating an account, or doing the same thing through a provider: the social
 * buttons are a sign-UP here as much as a sign-in — an identity with no local
 * account is created on the way through the callback.
 */
export function SignUpForm({ siteKey, providers }: { siteKey: string; providers: ProviderOption[] }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [token, setToken] = useState<string | null>(null);
  const [resetSignal, setResetSignal] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (siteKey && !token) {
      setError("Please complete the anti-bot check.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/sign-up", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, email, password, turnstileToken: token }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Sign-up failed.");
        setBusy(false);
        setToken(null);
        setResetSignal((n) => n + 1);
        return;
      }
      // Confirm the browser kept the session cookie before entering the app
      // (same cookie-gate loop as sign-in can happen here).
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
            ? "Account created, but your browser did not keep the session cookie. Allow cookies for this page (an embedded preview may block them) or open the app in its own tab, then sign in."
            : "Sign-in could not be verified — check your connection and try again."
        );
        setBusy(false);
        setToken(null);
        setResetSignal((n) => n + 1);
        return;
      }
      // The probe above proved the cookie is stored — hand off to the router.
      router.push("/dashboard");
    } catch {
      setError("Network error — try again.");
      setBusy(false);
      setToken(null);
      setResetSignal((n) => n + 1);
    }
  }

  return (
    <div className="card p-7">
      <h1 className="text-2xl font-bold">Create your account</h1>
      <p className="mt-1 text-sm text-muted">
        You&apos;ll get your own station dashboard with AutoDJ.
      </p>

      <form onSubmit={submit} className="mt-6 space-y-4">
        {error ? <Alert>{error}</Alert> : null}
        <Field label="Name">
          <input
            className="input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="DJ Nova"
            autoComplete="name"
          />
        </Field>
        <Field label="Email">
          <input
            className="input"
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            autoComplete="email"
          />
        </Field>
        <Field label="Password" hint="At least 10 characters, with a letter and a number.">
          <input
            className="input"
            type="password"
            required
            minLength={10}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="••••••••••"
            autoComplete="new-password"
          />
        </Field>
        {siteKey ? (
          <TurnstileWidget siteKey={siteKey} onToken={setToken} resetSignal={resetSignal} />
        ) : null}
        <button className="btn btn-primary w-full !py-2.5" disabled={busy}>
          {busy ? "Creating account…" : "Create account"}
        </button>
      </form>

      <OAuthButtons providers={providers} next="/dashboard" />

      <p className="mt-4 text-sm text-muted">
        Already registered?{" "}
        <Link href="/auth/sign-in" className="text-ember hover:underline">
          Sign in
        </Link>
      </p>
    </div>
  );
}
