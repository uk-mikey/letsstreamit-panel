"use client";

import { useState } from "react";
import { Alert } from "@/components/ui";

/**
 * Billing portal (feature 1) — lets a listener change or cancel their own
 * membership without the station owner touching Stripe.
 */
export function MembershipPortalButton({ stationId }: { stationId: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function open() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/stations/${stationId}/membership`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "portal" }),
      });
      const data = (await res.json()) as { url?: string; error?: string };
      if (!res.ok || !data.url) setError(data.error || "Could not open the billing portal.");
      else window.location.assign(data.url);
    } catch {
      setError("Network error — try again.");
    }
    setBusy(false);
  }

  return (
    <span className="inline-flex flex-col items-end gap-1">
      {error ? <Alert>{error}</Alert> : null}
      <button className="btn btn-ghost !py-1 !text-xs" onClick={open} disabled={busy}>
        {busy ? "Opening…" : "Manage billing"}
      </button>
    </span>
  );
}
