"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Alert } from "@/components/ui";

function VerifyFlow() {
  const params = useSearchParams();
  const token = params.get("token") || "";
  const [state, setState] = useState<"working" | "ok" | "fail">(
    token ? "working" : "fail"
  );
  const [message, setMessage] = useState(
    token ? "Verifying your email…" : "This verification link is missing its token."
  );

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    const run = async () => {
      await new Promise((r) => setTimeout(r, 0)); // defer state updates out of the effect body
      try {
        const res = await fetch("/api/auth/verify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token }),
        });
        const data = await res.json();
        if (cancelled) return;
        if (res.ok) {
          setState("ok");
          setMessage("Your email is verified. You're all set!");
        } else {
          setState("fail");
          setMessage(data.error || "This link is invalid or expired.");
        }
      } catch {
        if (!cancelled) {
          setState("fail");
          setMessage("Network error — try again later.");
        }
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [token]);

  return (
    <div className="card p-7 text-center">
      <div className="mx-auto mb-4 h-12 w-12 rounded-full bg-gradient-to-br from-ember to-flame" />
      <h1 className="text-xl font-bold">
        {state === "working" ? "Verifying…" : state === "ok" ? "Email verified" : "Verification failed"}
      </h1>
      <div className="mt-3">
        {state === "ok" ? <Alert kind="ok">{message}</Alert> : <Alert>{message}</Alert>}
      </div>
      <Link href="/dashboard" className="btn btn-primary mt-5 w-full">
        Go to dashboard
      </Link>
    </div>
  );
}

export default function VerifyPage() {
  return (
    <Suspense>
      <VerifyFlow />
    </Suspense>
  );
}
