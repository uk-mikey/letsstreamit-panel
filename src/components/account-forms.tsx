"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert, Field } from "@/components/ui";
import { HeadingIcon } from "@/components/heading-icon";

export function AccountForms({ initialName, email }: { initialName: string; email: string }) {
  const router = useRouter();
  const [name, setName] = useState(initialName);
  const [newEmail, setNewEmail] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [state, setState] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  async function patch(payload: Record<string, unknown>, tag: string) {
    setBusy(tag);
    setState(null);
    try {
      const res = await fetch("/api/account", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) setState({ kind: "error", text: data.error || "Update failed." });
      else {
        if (data.updated === "email")
          setState({ kind: "ok", text: "Email updated — check the new inbox for the verification link." });
        else setState({ kind: "ok", text: "Saved." });
        if (data.updated === "email" || data.updated === "name") router.refresh();
        if (data.updated === "password") {
          setCurrentPassword("");
          setNewPassword("");
        }
        if (data.updated === "email") {
          setNewEmail("");
          setCurrentPassword("");
        }
      }
    } catch {
      setState({ kind: "error", text: "Network error." });
    }
    setBusy(null);
  }

  return (
    <div className="space-y-6">
      {state ? <Alert kind={state.kind}>{state.text}</Alert> : null}

      {/* Name */}
      <div className="card p-6">
        <h2 className="flex items-center gap-2 font-bold">
          <HeadingIcon icon="👤" />
          Profile
        </h2>
        <p className="mt-1 text-sm text-muted">Signed in as {email}</p>
        <form
          className="mt-4 space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            patch({ name }, "name");
          }}
        >
          <Field label="Display name">
            <input
              className="input"
              value={name}
              maxLength={80}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <button className="btn btn-primary !py-1.5 !text-sm" disabled={busy !== null}>
            {busy === "name" ? "Saving…" : "Save name"}
          </button>
        </form>
      </div>

      {/* Email */}
      <div className="card p-6">
        <h2 className="flex items-center gap-2 font-bold">
          <HeadingIcon icon="✉️" />
          Change email
        </h2>
        <p className="mt-1 text-sm text-muted">
          Changing your email requires your current password and re-verification.
        </p>
        <form
          className="mt-4 space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            patch({ newEmail, currentPassword }, "email");
          }}
        >
          <Field label="New email">
            <input
              className="input"
              type="email"
              required
              value={newEmail}
              onChange={(e) => setNewEmail(e.target.value)}
              placeholder="new@example.com"
            />
          </Field>
          <Field label="Current password">
            <input
              className="input"
              type="password"
              required
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              autoComplete="current-password"
            />
          </Field>
          <button className="btn btn-primary !py-1.5 !text-sm" disabled={busy !== null}>
            {busy === "email" ? "Updating…" : "Update email"}
          </button>
        </form>
      </div>

      {/* Password */}
      <div className="card p-6">
        <h2 className="flex items-center gap-2 font-bold">
          <HeadingIcon icon="🔒" />
          Change password
        </h2>
        <form
          className="mt-4 space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            patch({ currentPassword, newPassword }, "password");
          }}
        >
          <Field label="Current password">
            <input
              className="input"
              type="password"
              required
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              autoComplete="current-password"
            />
          </Field>
          <Field label="New password" hint="At least 10 characters, with a letter and a number.">
            <input
              className="input"
              type="password"
              required
              minLength={10}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              autoComplete="new-password"
            />
          </Field>
          <button className="btn btn-primary !py-1.5 !text-sm" disabled={busy !== null}>
            {busy === "password" ? "Updating…" : "Update password"}
          </button>
        </form>
      </div>
    </div>
  );
}
