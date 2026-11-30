"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Alert } from "@/components/ui";
import { userRadioIcon } from "@/lib/admin-users-icons";
import { AUDIO_ENGINE_CHOICES } from "@/lib/engines";

type UserRow = {
  id: string;
  email: string;
  name: string;
  role: string;
  suspended: boolean;
  emailVerified: boolean;
  /** Assigned streaming server ("" = the account chooses per station). */
  streamingEngine: string;
  createdAt: string;
};

type Draft = { name: string; email: string };

export function AdminUsersTable() {
  const router = useRouter();
  const [users, setUsers] = useState<UserRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>({ name: "", email: "" });

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await fetch("/api/admin/users");
        const data = await res.json();
        if (!alive) return;
        if (!res.ok) setError(data.error || "Failed to load users.");
        else setUsers(data.users);
      } catch {
        if (alive) setError("Network error.");
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  async function patch(id: string, payload: Record<string, unknown>, note?: string) {
    setBusy(id + JSON.stringify(payload));
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/admin/users/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) setError(data.error || "Update failed.");
      else {
        setUsers((prev) => (prev || []).map((u) => (u.id === id ? { ...u, ...(data.user || payload) } : u)));
        if (note) setNotice(note);
      }
    } catch {
      setError("Network error.");
    }
    setBusy(null);
    router.refresh();
  }

  async function saveProfile(u: UserRow) {
    const name = draft.name.trim();
    const email = draft.email.trim().toLowerCase();
    const payload: Record<string, unknown> = {};
    if (name && name !== u.name) payload.name = name;
    if (email && email !== u.email) payload.email = email;
    if (Object.keys(payload).length === 0) {
      setEditing(null);
      return;
    }
    // Changing the address un-verifies it, so say so before it surprises anyone.
    if (payload.email) {
      const confirmed = confirm(
        `Change ${u.email} to ${email}? The new address is marked unverified until you confirm it or they click the link.`
      );
      if (!confirmed) return;
    }
    await patch(u.id, payload, payload.email ? "Profile updated — the new address is unverified." : "Profile updated.");
    setEditing(null);
  }

  /** Assign the streaming server this account's new radio stations run on. */
  async function assign(u: UserRow, engine: string) {
    const label = engine
      ? AUDIO_ENGINE_CHOICES.find((choice) => choice.value === engine)?.label ?? engine
      : "";
    await patch(
      u.id,
      { streamingEngine: engine },
      engine
        ? `${u.email} is now assigned to ${label}. New radio stations on this account will run on it; existing stations keep the server they were built on.`
        : `${u.email} can choose any streaming server again.`
    );
  }

  async function remove(u: UserRow) {
    if (
      !confirm(
        `Delete ${u.email}? This permanently removes the account, its sessions and all of its stations (engines are stopped first).`
      )
    )
      return;
    setBusy(u.id + ":delete");
    setError(null);
    try {
      const res = await fetch(`/api/admin/users/${u.id}`, { method: "DELETE" });
      const data = await res.json();
      if (!res.ok) setError(data.error || "Delete failed.");
      else setUsers((prev) => (prev || []).filter((x) => x.id !== u.id));
    } catch {
      setError("Network error.");
    }
    setBusy(null);
    router.refresh();
  }

  if (!users) return <div className="card p-6 text-muted">{error ? <Alert>{error}</Alert> : "Loading users…"}</div>;

  return (
    <div className="space-y-4">
      {error ? <Alert>{error}</Alert> : null}
      {notice ? <div className="card p-3 text-sm">{notice}</div> : null}
      <div className="card overflow-x-auto p-6">
        <table className="data">
          <thead>
            <tr>
              <th>User</th>
              <th>Email</th>
              <th>Role</th>
              <th>Streaming server</th>
              <th>Verified</th>
              <th>Status</th>
              <th>Joined</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id}>
                {editing === u.id ? (
                  <>
                    <td>
                      <input
                        className="input"
                        value={draft.name}
                        maxLength={80}
                        placeholder="Display name"
                        onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
                      />
                    </td>
                    <td>
                      <input
                        className="input"
                        type="email"
                        value={draft.email}
                        placeholder="name@example.com"
                        onChange={(e) => setDraft((d) => ({ ...d, email: e.target.value }))}
                      />
                    </td>
                    <td colSpan={5} className="text-muted">
                      Role, streaming server, verification and suspension are unchanged by a
                      profile edit.
                    </td>
                  </>
                ) : (
                  <>
                    <td className="font-medium">
                      <span className="inline-flex items-center gap-2">
                        <span className="shrink-0 rounded-full border border-edge bg-raised p-0.5 text-center text-xs font-bold text-muted">
                          {u.name?.[0]?.toUpperCase() ?? "—"}
                        </span>
                        {u.name || "—"}
                      </span>
                    </td>
                    <td className="text-muted">{u.email}</td>
                    <td>
                      <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider tabular-nums ${u.role === "admin" ? "border-ember/40 bg-ember/12 text-ember-400" : "border-border bg-raised text-muted"}`}>
                        <span className="shrink-0">{userRadioIcon(12)}</span>
                        {u.role}
                      </span>
                    </td>
                    <td>
                      {u.role === "admin" ? (
                        <span
                          className="text-xs text-muted"
                          title="Admins choose a streaming server for each station."
                        >
                          per station
                        </span>
                      ) : (
                        <select
                          className="input max-w-56 !py-1 !text-xs"
                          value={u.streamingEngine || ""}
                          disabled={busy !== null}
                          title="The streaming server this account's new radio stations run on"
                          onChange={(e) => void assign(u, e.target.value)}
                        >
                          <option value="">User&apos;s choice</option>
                          {AUDIO_ENGINE_CHOICES.map((choice) => (
                            <option key={choice.value} value={choice.value}>
                              {choice.label}
                            </option>
                          ))}
                        </select>
                      )}
                    </td>
                    <td>
                      {u.emailVerified ? (
                        <span className="badge badge-ok">verified</span>
                      ) : (
                        <span className="badge badge-stopped">pending</span>
                      )}
                    </td>
                    <td>
                      {u.suspended ? (
                        <span className="badge badge-error">suspended</span>
                      ) : (
                        <span className="badge badge-ok">active</span>
                      )}
                    </td>
                    <td className="text-muted">{new Date(u.createdAt).toLocaleDateString()}</td>
                  </>
                )}
                <td>
                  <div className="flex flex-wrap justify-end gap-2">
                    {editing === u.id ? (
                      <>
                        <button
                          className="btn btn-primary !py-1 !px-2 !text-xs"
                          disabled={busy !== null}
                          onClick={() => saveProfile(u)}
                        >
                          Save
                        </button>
                        <button
                          className="btn btn-ghost !py-1 !px-2 !text-xs"
                          disabled={busy !== null}
                          onClick={() => setEditing(null)}
                        >
                          Cancel
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          className="btn btn-ghost !py-1 !px-2 !text-xs"
                          disabled={busy !== null}
                          onClick={() => {
                            setError(null);
                            setNotice(null);
                            setDraft({ name: u.name || "", email: u.email });
                            setEditing(u.id);
                          }}
                        >
                          Edit
                        </button>
                        {u.emailVerified ? null : (
                          <button
                            className="btn btn-ghost !py-1 !px-2 !text-xs"
                            disabled={busy !== null}
                            title="Mark this address as confirmed, without the email round trip"
                            onClick={() =>
                              patch(u.id, { emailVerified: true }, `Confirmed ${u.email} — they can sign in without the verification mail.`)
                            }
                          >
                            Confirm email
                          </button>
                        )}
                        <button
                          className="btn btn-ghost !py-1 !px-2 !text-xs"
                          disabled={busy !== null}
                          onClick={() => patch(u.id, { role: u.role === "admin" ? "user" : "admin" })}
                        >
                          {u.role === "admin" ? "Make user" : "Make admin"}
                        </button>
                        <button
                          className={`btn !py-1 !px-2 !text-xs ${u.suspended ? "btn-primary" : "btn-danger"}`}
                          disabled={busy !== null}
                          onClick={() => {
                            if (!u.suspended && !confirm(`Suspend ${u.email}? Their sessions end immediately.`))
                              return;
                            patch(u.id, { suspended: !u.suspended });
                          }}
                        >
                          {u.suspended ? "Unsuspend" : "Suspend"}
                        </button>
                        <button
                          className="btn btn-danger !py-1 !px-2 !text-xs"
                          disabled={busy !== null}
                          onClick={() => remove(u)}
                        >
                          Delete
                        </button>
                      </>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
