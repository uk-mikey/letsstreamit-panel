"use client";

import { useState } from "react";
import { Alert, CopyButton, Field } from "@/components/ui";

export type CrewMemberView = {
  id: string;
  email: string;
  pending: boolean;
  invitedAt: string;
  hasAccount: boolean;
};

function fmtDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

/**
 * Invite DJs to operate this station. An address that already has a panel
 * account is on the crew straight away; anything else gets a one-time link the
 * owner can hand over by chat or email, since self-hosted installs may not have
 * outbound mail configured.
 */
export function CrewManager({
  stationId,
  initial,
}: {
  stationId: string;
  initial: CrewMemberView[];
}) {
  const [members, setMembers] = useState<CrewMemberView[]>(initial);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);

  async function invite(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNote(null);
    setInviteUrl(null);
    try {
      const res = await fetch(`/api/stations/${stationId}/crew`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Could not send that invite.");
      } else {
        const member: CrewMemberView = { ...data.member, hasAccount: !data.member.pending };
        setMembers((prev) => [...prev.filter((m) => m.id !== member.id), member]);
        setEmail("");
        if (data.inviteUrl) {
          setInviteUrl(data.inviteUrl);
          setNote(
            `${member.email} has no account yet — send them this one-time link. It stops working the moment they use it.`
          );
        } else {
          setNote(`${member.email} has an account, so they can open this station right now.`);
        }
      }
    } catch {
      setError("Network error.");
    }
    setBusy(false);
  }

  async function remove(member: CrewMemberView) {
    setError(null);
    setNote(null);
    try {
      const res = await fetch(
        `/api/stations/${stationId}/crew?crewId=${encodeURIComponent(member.id)}`,
        { method: "DELETE" }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || "Could not remove that DJ.");
        return;
      }
      setMembers((prev) => prev.filter((m) => m.id !== member.id));
      setNote(`${member.email} no longer has access to this station.`);
    } catch {
      setError("Network error.");
    }
  }

  const active = members.filter((m) => !m.pending);
  const pending = members.filter((m) => m.pending);

  return (
    <div className="space-y-5">
      {error ? <Alert>{error}</Alert> : null}
      {note ? <Alert kind="ok">{note}</Alert> : null}

      <form onSubmit={invite} className="flex flex-wrap items-end gap-3">
        <div className="min-w-[16rem] flex-1">
          <Field
            label="Invite a DJ"
            hint="They get the library, playlists, schedule, rotation, stats and going live — not your settings, branding or billing."
          >
            <input
              className="input"
              type="email"
              value={email}
              placeholder="dj@example.com"
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setEmail(e.target.value)}
            />
          </Field>
        </div>
        <button className="btn btn-primary" disabled={busy || email.trim().length === 0}>
          {busy ? "Inviting…" : "Invite DJ"}
        </button>
      </form>

      {inviteUrl ? (
        <div className="rounded-lg border border-edge bg-raised p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-sm font-semibold">One-time invite link</div>
              <code className="mt-1 block truncate font-mono text-xs text-muted">{inviteUrl}</code>
            </div>
            <CopyButton value={inviteUrl} label="Copy link" />
          </div>
          <p className="mt-2 text-xs text-muted">
            They sign in (or create an account with that address) and open the link to join.
          </p>
        </div>
      ) : null}

      <div className="overflow-x-auto">
        <table className="data w-full text-sm">
          <thead>
            <tr>
              <th className="text-left">DJ</th>
              <th className="text-left">Status</th>
              <th className="text-left">Invited</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {members.length === 0 ? (
              <tr>
                <td colSpan={4} className="text-muted">
                  No DJs yet — you are running this station on your own.
                </td>
              </tr>
            ) : (
              [...active, ...pending].map((m) => (
                <tr key={m.id}>
                  <td className="font-mono text-xs">{m.email}</td>
                  <td>
                    <span className={`badge ${m.pending ? "badge-ember" : "badge-ok"}`}>
                      {m.pending ? "Invite pending" : "DJ"}
                    </span>
                  </td>
                  <td className="text-muted">{fmtDate(m.invitedAt)}</td>
                  <td className="text-right">
                    <button
                      type="button"
                      className="btn btn-ghost !py-1 !px-2 !text-xs text-[#ff8a80]"
                      onClick={() => void remove(m)}
                    >
                      Remove
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <p className="text-xs text-muted">
        Crew members see this station on their own dashboard and can start and stop the stream,
        manage the media library, playlists, schedule and rotation, and read the listener stats.
        Removing someone takes effect immediately.
      </p>
    </div>
  );
}
