"use client";

import { useState } from "react";
import Link from "next/link";
import { Alert, Field } from "@/components/ui";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/forgot-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      if (!res.ok) {
        setError("Something went wrong.");
        setBusy(false);
        return;
      }
      setSent(true);
    } catch {
      setError("Network error — try again.");
    }
    setBusy(false);
  }

  return (
    <div className="card p-7">
      <h1 className="text-2xl font-bold">Reset your password</h1>
      <p className="mt-1 text-sm text-muted">
        We&apos;ll email you a link to choose a new password.
      </p>

      {sent ? (
        <div className="mt-6 space-y-4">
          <Alert kind="ok">
            If an account exists for that email, a reset link is on its way. Check your inbox
            (and spam folder).
          </Alert>
          <Link href="/auth/sign-in" className="btn btn-ghost w-full">
            Back to sign in
          </Link>
        </div>
      ) : (
        <form onSubmit={submit} className="mt-6 space-y-4">
          {error ? <Alert>{error}</Alert> : null}
          <Field label="Email">
            <input
              className="input"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
            />
          </Field>
          <button className="btn btn-primary w-full !py-2.5" disabled={busy}>
            {busy ? "Sending…" : "Send reset link"}
          </button>
        </form>
      )}

      <p className="mt-4 text-sm text-muted">
        Remembered it?{" "}
        <Link href="/auth/sign-in" className="text-ember hover:underline">
          Sign in
        </Link>
      </p>
    </div>
  );
}
