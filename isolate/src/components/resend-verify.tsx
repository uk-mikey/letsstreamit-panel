"use client";

import { useState } from "react";
import { Alert } from "@/components/ui";

export function ResendVerifyButton() {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  return (
    <div className="space-y-2">
      <button
        className="btn btn-ghost !py-1.5 !text-sm"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setMsg(null);
          try {
            const res = await fetch("/api/auth/resend-verification", { method: "POST" });
            const data = await res.json();
            if (res.ok) setMsg({ kind: "ok", text: data.message || "Verification email sent." });
            else setMsg({ kind: "error", text: data.error || "Could not send email." });
          } catch {
            setMsg({ kind: "error", text: "Network error." });
          }
          setBusy(false);
        }}
      >
        {busy ? "Sending…" : "Resend verification email"}
      </button>
      {msg ? <Alert kind={msg.kind}>{msg.text}</Alert> : null}
    </div>
  );
}
