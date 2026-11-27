"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

export function SignOutButton() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button
      className="btn btn-ghost !py-1.5 !px-3 !text-sm"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          await fetch("/api/auth/sign-out", { method: "POST" });
        } finally {
          router.push("/auth/sign-in");
          router.refresh();
        }
      }}
    >
      {busy ? "…" : "Sign out"}
    </button>
  );
}
