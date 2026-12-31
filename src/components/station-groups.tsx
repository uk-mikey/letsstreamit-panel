"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Alert, Field } from "@/components/ui";
import type { ApplyOutcome, GroupView, OwnedStation } from "@/lib/station-groups";

/**
 * Station groups in the UI (src/lib/station-groups.ts).
 *
 * One card per group: members, main station and the four copy actions. Every
 * action answers with one outcome per target station, so a partial failure (a
 * track missing from a library, a rotation rule skipped) is shown next to the
 * station it belongs to instead of being hidden behind "done".
 */

type PlaylistOption = { id: string; name: string; itemCount: number; playbackMode: string };

function toggle(id: string, list: string[], set: (v: string[]) => void) {
  set(list.includes(id) ? list.filter((v) => v !== id) : [...list, id]);
}

async function sendJson(url: string, method: "GET" | "POST" | "PATCH" | "DELETE", body?: unknown): Promise<Record<string, unknown>> {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data: Record<string, unknown> = {};
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    // Empty or non-JSON answer: fall through to the status check.
  }
  if (!res.ok) {
    throw new Error(typeof data.error === "string" && data.error ? data.error : `Request failed (${res.status}).`);
  }
  return data;
}

export function StationGroups({
  initialGroups,
  stations,
}: {
  initialGroups: GroupView[];
  stations: OwnedStation[];
}) {
  const [groups, setGroups] = useState<GroupView[]>(initialGroups);
  const [name, setName] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    try {
      const data = await sendJson("/api/groups", "GET");
      if (Array.isArray(data.groups)) setGroups(data.groups as GroupView[]);
    } catch {
      // The page keeps the last list it had; the next action refreshes again.
    }
  }, []);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await sendJson("/api/groups", "POST", { name, stationIds: picked });
      setName("");
      setPicked([]);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the group.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="card p-6">
        <h2 className="flex items-center gap-2 font-bold">
          <span aria-hidden>➕</span> New group
        </h2>
        <p className="mt-1 text-sm text-muted">
          Only your own stations can go in a group. The first station you pick starts as the main
          station; you can change that afterwards.
        </p>
        {stations.length === 0 ? (
          <p className="mt-4 text-sm text-muted">
            You have no stations yet. <Link className="font-semibold text-ember hover:underline" href="/dashboard">Create a station</Link>{" "}
            first.
          </p>
        ) : (
          <form className="mt-4 space-y-4" onSubmit={create}>
            <Field label="Group name">
              <input
                className="input w-full"
                maxLength={80}
                required
                value={name}
                placeholder="e.g. Dance family"
                onChange={(e) => setName(e.target.value)}
              />
            </Field>
            <fieldset>
              <legend className="text-sm font-medium text-muted">Stations in this group</legend>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                {stations.map((s) => (
                  <label key={s.id} className="flex cursor-pointer items-center gap-2 rounded-lg border border-edge bg-raised p-3 text-sm">
                    <input
                      type="checkbox"
                      checked={picked.includes(s.id)}
                      onChange={() => toggle(s.id, picked, setPicked)}
                    />
                    <span className="min-w-0 flex-1 truncate font-semibold">{s.name}</span>
                    <span className={`badge ${s.status === "running" ? "badge-ok" : ""}`}>{s.status}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            {error ? <Alert>{error}</Alert> : null}
            <button className="btn btn-primary" disabled={busy || !name.trim() || picked.length === 0}>
              {busy ? "Creating…" : "Create group"}
            </button>
          </form>
        )}
      </div>

      {groups.length === 0 ? (
        <div className="card p-6">
          <p className="text-sm text-muted">No station groups yet.</p>
        </div>
      ) : null}

      {groups.map((group) => (
        <GroupCard key={group.id} group={group} stations={stations} onChanged={refresh} />
      ))}
    </div>
  );
}

function GroupCard({
  group,
  stations,
  onChanged,
}: {
  group: GroupView;
  stations: OwnedStation[];
  onChanged: () => Promise<void>;
}) {
  const memberIds = group.stations.map((s) => s.id);
  const memberKey = memberIds.join(",");
  const [name, setName] = useState(group.name);
  const [members, setMembers] = useState<string[]>(memberIds);
  const [sourceId, setSourceId] = useState<string>(group.mainStationId ?? memberIds[0] ?? "");
  const [playlists, setPlaylists] = useState<PlaylistOption[]>([]);
  const [playlistId, setPlaylistId] = useState("");
  const [playlistsLoaded, setPlaylistsLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [outcome, setOutcome] = useState<{ title: string; items: ApplyOutcome[] } | null>(null);

  useEffect(() => {
    setName(group.name);
  }, [group.name]);
  useEffect(() => {
    setMembers(memberKey ? memberKey.split(",") : []);
  }, [memberKey]);

  // The source station must always be a current member.
  useEffect(() => {
    setSourceId((cur) => (cur && memberKey.split(",").includes(cur) ? cur : group.mainStationId ?? memberIds[0] ?? ""));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [memberKey, group.mainStationId]);

  // Playlists of the chosen source station, for the copy picker.
  useEffect(() => {
    let alive = true;
    setPlaylistId("");
    setPlaylists([]);
    setPlaylistsLoaded(false);
    if (!sourceId) return;
    fetch(`/api/groups/${group.id}/playlists?stationId=${encodeURIComponent(sourceId)}`, { cache: "no-store" })
      .then(async (res) => {
        const data = (await res.json().catch(() => ({}))) as { playlists?: PlaylistOption[]; error?: string };
        if (!res.ok) throw new Error(data.error || "Could not load playlists.");
        if (alive) {
          setPlaylists(Array.isArray(data.playlists) ? data.playlists : []);
          setPlaylistsLoaded(true);
        }
      })
      .catch(() => {
        if (alive) setPlaylistsLoaded(true);
      });
    return () => {
      alive = false;
    };
  }, [group.id, sourceId]);

  async function saveName() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await sendJson(`/api/groups/${group.id}`, "PATCH", { name });
      setNotice("Name saved.");
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not rename the group.");
    } finally {
      setBusy(false);
    }
  }

  async function saveMembers() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await sendJson(`/api/groups/${group.id}`, "PATCH", { stationIds: members });
      setNotice("Stations saved.");
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the stations.");
    } finally {
      setBusy(false);
    }
  }

  async function setMain(mainStationId: string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await sendJson(`/api/groups/${group.id}`, "PATCH", { mainStationId });
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not set the main station.");
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!window.confirm(`Delete the group "${group.name}"? The stations themselves stay as they are.`)) return;
    setBusy(true);
    setError("");
    try {
      await sendJson(`/api/groups/${group.id}`, "DELETE");
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete the group.");
      setBusy(false);
    }
  }

  async function apply(action: "playlist" | "schedule" | "rotation" | "relay", title: string) {
    setBusy(true);
    setError("");
    setNotice("");
    setOutcome(null);
    try {
      const body: Record<string, unknown> = { action };
      if (action === "playlist") {
        body.sourceStationId = sourceId;
        body.playlistId = playlistId;
      } else if (action === "schedule" || action === "rotation") {
        body.sourceStationId = sourceId;
      }
      const data = await sendJson(`/api/groups/${group.id}/apply`, "POST", body);
      const items = Array.isArray(data.results) ? (data.results as ApplyOutcome[]) : [];
      setOutcome({ title, items });
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The action failed.");
    } finally {
      setBusy(false);
    }
  }

  const main = group.stations.find((s) => s.id === group.mainStationId) ?? null;
  const others = group.stations.length - 1;
  const source = group.stations.find((s) => s.id === sourceId) ?? null;
  const canCopy = !busy && others > 0 && !!sourceId;

  return (
    <section className="card p-6" aria-label={`Station group ${group.name}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="flex flex-wrap items-center gap-2 text-lg font-bold">
            <span aria-hidden>🗂️</span>
            <span className="break-words">{group.name}</span>
            <span className="badge">{group.stations.length} station{group.stations.length === 1 ? "" : "s"}</span>
          </h2>
          <p className="mt-1 text-xs text-muted">
            {main ? (
              <>Main station: <span className="font-semibold text-foreground">{main.name}</span></>
            ) : (
              "No main station picked yet."
            )}
          </p>
        </div>
        <button type="button" className="btn btn-ghost !py-1 !text-xs" disabled={busy} onClick={() => void remove()}>
          Delete group
        </button>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <div className="space-y-2">
          <Field label="Group name">
            <div className="flex gap-2">
              <input className="input w-full" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
              <button
                type="button"
                className="btn btn-ghost"
                disabled={busy || !name.trim() || name.trim() === group.name}
                onClick={() => void saveName()}
              >
                Rename
              </button>
            </div>
          </Field>
          <Field label="Main station" hint="The station the other members fall back to when their AutoDJ has nothing to play.">
            <select
              className="input w-full"
              value={group.mainStationId ?? ""}
              disabled={busy || group.stations.length === 0}
              onChange={(e) => void setMain(e.target.value)}
            >
              {group.mainStationId ? null : <option value="">Pick a main station…</option>}
              {group.stations.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </Field>
        </div>

        <div>
          <div className="text-sm font-medium text-muted">Stations in this group</div>
          <div className="mt-2 grid gap-2">
            {stations.map((s) => (
              <label key={s.id} className="flex cursor-pointer items-center gap-2 rounded-lg border border-edge bg-raised p-2.5 text-sm">
                <input
                  type="checkbox"
                  checked={members.includes(s.id)}
                  onChange={() => toggle(s.id, members, setMembers)}
                />
                <span className="min-w-0 flex-1 truncate font-semibold">{s.name}</span>
                <span className={`badge ${s.status === "running" ? "badge-ok" : ""}`}>{s.status}</span>
              </label>
            ))}
          </div>
          <button
            type="button"
            className="btn btn-ghost mt-2"
            disabled={busy || members.length === 0 || members.join(",") === memberKey}
            onClick={() => void saveMembers()}
          >
            Save stations
          </button>
        </div>
      </div>

      {error ? (
        <div className="mt-4">
          <Alert>{error}</Alert>
        </div>
      ) : null}
      {notice ? (
        <div className="mt-4">
          <Alert kind="ok">{notice}</Alert>
        </div>
      ) : null}

      <hr className="my-5 border-edge" />

      <h3 className="font-bold">Apply to the group</h3>
      <p className="mt-1 text-sm text-muted">
        Each action changes every member station except the source station, and says what happened on
        each one.
      </p>

      {others <= 0 ? (
        <p className="mt-3 text-sm text-muted">A group needs at least two stations to copy from one to another.</p>
      ) : (
        <div className="mt-4 space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Source station (taken from this member)">
              <select className="input w-full" value={sourceId} onChange={(e) => setSourceId(e.target.value)}>
                {group.stations.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Playlist to copy">
              <select
                className="input w-full"
                value={playlistId}
                disabled={!playlists.length}
                onChange={(e) => setPlaylistId(e.target.value)}
              >
                <option value="">
                  {playlistsLoaded
                    ? playlists.length
                      ? "Choose a playlist…"
                      : "This station has no playlists"
                    : "Loading playlists…"}
                </option>
                {playlists.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.itemCount} track{p.itemCount === 1 ? "" : "s"})
                  </option>
                ))}
              </select>
            </Field>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="btn btn-primary"
              disabled={!canCopy || !playlistId}
              onClick={() => void apply("playlist", `Copy playlist from ${source?.name ?? "source"}`)}
            >
              Copy playlist
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              disabled={!canCopy}
              onClick={() => void apply("schedule", `Copy schedule from ${source?.name ?? "source"}`)}
            >
              Copy schedule
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              disabled={!canCopy}
              onClick={() => void apply("rotation", `Copy rotation from ${source?.name ?? "source"}`)}
            >
              Copy rotation
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              disabled={busy || !main || others <= 0}
              onClick={() => void apply("relay", `Backup stream: relay ${main?.name ?? "the main station"}`)}
            >
              Relay main stream
            </button>
          </div>

          <p className="text-xs leading-relaxed text-muted">
            A playlist copy matches tracks by file name against each station&apos;s own library: tracks a
            station does not have are skipped and counted. The copy is named &quot;(from station)&quot; and an
            existing copy with that name is updated. Relay sets each other station&apos;s backup stream to the
            main station&apos;s stream; restart that station&apos;s AutoDJ to apply it.
          </p>

          {outcome ? (
            <div className="rounded-xl border border-edge bg-raised p-4" role="status">
              <div className="text-sm font-bold">{outcome.title}</div>
              {outcome.items.length === 0 ? (
                <p className="mt-2 text-sm text-muted">No station reported a result.</p>
              ) : (
                <ul className="mt-3 space-y-2">
                  {outcome.items.map((item) => (
                    <li key={item.stationId} className="flex flex-wrap items-start gap-2 text-sm">
                      <span className={`badge ${item.ok ? "badge-ok" : "badge-error"}`}>{item.ok ? "done" : "not done"}</span>
                      <span className="font-semibold">{item.stationName}</span>
                      <span className="min-w-0 text-muted">{item.detail}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}
