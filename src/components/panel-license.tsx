"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Alert, Field } from "@/components/ui";
import type { PanelLicenseInfo } from "@/lib/panel-license";

/**
 * The notice a Pro feature shows on an active licence of another plan. AI and
 * Red5 Pro both use it, so the sentence and the link live in one place.
 */
export function ProFeatureNotice({ feature }: { feature: "AI" | "Red5 Pro" }) {
  return (
    <p className="card p-4 text-sm">
      {feature} is a Pro feature. Enter a Pro licence key on the{" "}
      <Link href="/license" className="underline">
        Licence page
      </Link>{" "}
      to use it.
    </p>
  );
}

/** The key form an administrator uses to set or replace the licence. */
export function PanelLicenseForm({ replacing = false }: { replacing?: boolean }) {
  const router = useRouter();
  const [key, setKey] = useState("");
  const [writeToken, setWriteToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const token = writeToken.trim();
    if (token && !/^[A-Za-z0-9._~-]{8,200}$/.test(token)) {
      setError(
        "The write token should be 8-200 letters, digits or . _ ~ - characters, with no spaces. Clear it to unlock without one."
      );
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/license", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key, writeToken }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        warning?: string;
      };
      if (!res.ok) {
        setError(data.error || "That licence key could not be verified.");
        return;
      }
      setKey("");
      setWriteToken("");
      if (data.warning) window.alert(data.warning);
      router.refresh();
    } catch {
      setError("Network error — the licence server was not reached.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={`card ${replacing ? "p-4" : "p-6"}`}>
      <h1 className="text-2xl font-bold tracking-tight">
        {replacing ? "Use a different licence key" : "Enter the licence key"}
      </h1>
      <p className="mt-1 text-sm text-muted">
        {replacing
          ? "The new key replaces the one saved on this panel."
          : "Only an administrator can unlock this panel."}
      </p>

      <form onSubmit={submit} className="mt-4 space-y-4">
        <Field label="Licence key">
          <input
            className="input"
            name="license_key"
            type="text"
            required
            maxLength={80}
            autoComplete="off"
            spellCheck={false}
            placeholder="LSI-XXXXX-XXXXX-XXXXX-XXXXX"
            value={key}
            disabled={busy}
            onChange={(event) => setKey(event.target.value)}
          />
        </Field>

        <Field
          label="Write token (optional)"
          hint="Lets this panel issue customer keys. Paste the lsk_… write key from the licence server, or leave it empty and add it later in Server settings."
        >
          <input
            className="input"
            name="license_write_token"
            type="password"
            maxLength={200}
            autoComplete="off"
            spellCheck={false}
            placeholder="lsk_…"
            value={writeToken}
            disabled={busy}
            onChange={(event) => setWriteToken(event.target.value)}
          />
        </Field>

        {error ? <Alert>{error}</Alert> : null}

        <button className="btn btn-primary w-full" disabled={busy || !key.trim()}>
          {busy ? "Checking…" : replacing ? "Replace key" : "Unlock panel"}
        </button>
      </form>
    </section>
  );
}

/** The facts the licence server returned, shown after the panel is unlocked. */
export function PanelLicenseDetails({
  info,
  nextPath,
  statusUrl,
  pro,
  plan,
}: {
  info: PanelLicenseInfo;
  /** Where “Continue to panel” goes; omit it to hide the button. */
  nextPath?: string;
  statusUrl: string;
  pro: boolean;
  plan: string | null;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function refresh() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/license", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "refresh" }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setError(data.error || "The licence could not be checked.");
        return;
      }
      router.refresh();
    } catch {
      setError("Network error — the licence was not checked.");
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!window.confirm("Remove the licence from this panel and release its seat?")) return;
    setRemoving(true);
    setError(null);
    try {
      const res = await fetch("/api/license", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "deactivate" }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setError(data.error || "The licence could not be removed.");
        return;
      }
      router.refresh();
    } catch {
      setError("Network error — the licence was not removed.");
    } finally {
      setRemoving(false);
    }
  }

  const fields = info.fields.filter((field) => !/key/i.test(field.label));

  return (
    <section id="licence" className="card scroll-mt-24 p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Licence</h1>
          <p className="mt-1 text-sm text-muted">This panel is unlocked.</p>
          <p className="mt-1 text-sm text-muted">
            {pro
              ? "This licence includes AI and Red5 Pro."
              : plan
                ? `The ${plan} plan does not include AI or Red5 Pro. Both need a Pro licence.`
                : "This licence does not include AI or Red5 Pro. Both need a Pro licence."}
          </p>
        </div>
        <span className="badge badge-ok">{info.status}</span>
      </div>

      <dl className="mt-5 space-y-2 border-t border-edge pt-4">
        <div className="flex flex-wrap justify-between gap-2 text-sm">
          <dt className="text-muted">Key</dt>
          <dd className="font-mono">{info.keyMasked}</dd>
        </div>
        <div className="flex flex-wrap justify-between gap-2 text-sm">
          <dt className="text-muted">Server</dt>
          <dd className="font-mono">{info.server.replace(/^https?:\/\//, "")}</dd>
        </div>
        {fields.map((field) => (
          <div key={field.label} className="flex flex-wrap justify-between gap-2 text-sm">
            <dt className="text-muted">{field.label}</dt>
            <dd className="text-right font-medium">{field.value}</dd>
          </div>
        ))}
      </dl>

      {fields.length === 0 ? (
        <p className="mt-3 text-xs text-muted">
          The licence server did not return any details.
        </p>
      ) : null}

      <p className="mt-4 text-xs text-muted">
        Checked {info.checkedAt.slice(0, 16).replace("T", " ")} UTC ·{" "}
        <a className="underline" href={statusUrl} target="_blank" rel="noreferrer">
          Open licence status
        </a>
      </p>

      {error ? (
        <div className="mt-3">
          <Alert>{error}</Alert>
        </div>
      ) : null}

      <div className="mt-5 flex flex-wrap items-center gap-3">
        {nextPath ? (
          <Link href={nextPath} className="btn btn-primary">
            Continue to panel
          </Link>
        ) : null}
        <button
          type="button"
          className="btn btn-ghost"
          disabled={busy || removing}
          onClick={() => void refresh()}
        >
          {busy ? "Checking…" : "Check again"}
        </button>
        <button
          type="button"
          className="btn btn-ghost"
          disabled={busy || removing}
          onClick={() => void remove()}
        >
          {removing ? "Removing…" : "Remove licence"}
        </button>
      </div>

      <details className="mt-5 border-t border-edge pt-4">
        <summary className="cursor-pointer text-sm font-semibold">
          Use a different key
        </summary>
        <div className="mt-3">
          <PanelLicenseForm replacing />
        </div>
      </details>
    </section>
  );
}
