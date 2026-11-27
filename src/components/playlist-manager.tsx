"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert } from "@/components/ui";
import {
  PLAYLIST_MODES,
  parsePlaylistMode,
  playlistModeHint,
  playlistModeLabel,
} from "@/lib/rotation-shared";

type FileRow = { id: string; title: string | null; artist: string | null };
type PlaylistRow = { id: string; name: string; mediaIds?: string[]; playbackMode?: string };

/** Does this track match what the operator typed? Title and artist, which is
 *  what the row shows — never the path, which is not on screen. */
function matchesQuery(f: FileRow, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return `${f.title ?? ""} ${f.artist ?? ""}`.toLowerCase().includes(q);
}

export function PlaylistManager({
  stationId,
  initialPlaylists,
  allFiles,
}: {
  stationId: string;
  initialPlaylists: PlaylistRow[];
  allFiles: FileRow[];
}) {
  const router = useRouter();
  const [pls, setPls] = useState(initialPlaylists);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  // One line per playlist: what the last save or Rescan reported, shown under
  // the card it belongs to rather than as a page-wide banner nobody can place.
  const [notes, setNotes] = useState<Record<string, string>>({});

  // The tracks the search leaves on screen; every bulk action works on these,
  // so "select all" after a search means the same thing it looks like.
  const visible = allFiles.filter((f) => matchesQuery(f, query));
  const searching = query.trim().length > 0;

  async function createPl(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/stations/${stationId}/playlists`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Could not create playlist.");
      } else {
        setPls((prev) => [...prev, { id: data.playlist.id, name: data.playlist.name, mediaIds: [] }]);
        setName("");
      }
    } catch {
      setError("Network error.");
    }
    setBusy(false);
    router.refresh();
  }

  async function removePl(id: string) {
    if (!confirm("Delete this playlist?")) return;
    try {
      const res = await fetch(`/api/stations/${stationId}/playlists`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ playlistId: id }),
      });
      if (res.ok) setPls((prev) => prev.filter((p) => p.id !== id));
    } catch {
      setError("Delete failed.");
    }
    router.refresh();
  }

  /**
   * Play order (Playlists tab): how this playlist's own tracks come out — In
   * order, Shuffle, Random, or "Rotation decides" to leave it to the rotation
   * rules that play it. Saving rebuilds the AutoDJ queue, so the change reaches
   * the engine without a restart.
   */
  async function setPlayOrder(playlistId: string, mode: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/stations/${stationId}/playlists`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ playlistId, playbackMode: mode }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || "Could not save the play order.");
      } else {
        setPls((prev) =>
          prev.map((p) => (p.id === playlistId ? { ...p, playbackMode: mode } : p))
        );
        setNotes((prev) => ({
          ...prev,
          [playlistId]: `Play order set to ${playlistModeLabel(parsePlaylistMode(mode))}. AutoDJ queue rebuilt.`,
        }));
      }
    } catch {
      setError("Network error.");
    }
    setBusy(false);
    router.refresh();
  }

  /**
   * Rescan: re-read the station's media folder, drop the tracks whose file is
   * gone, and rebuild the AutoDJ queue from what this playlist holds now. The
   * report comes from the server, so it says what really changed.
   */
  async function rescanPl(playlistId: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/stations/${stationId}/playlists/rescan`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ playlistId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || "Rescan failed.");
      } else {
        setNotes((prev) => ({ ...prev, [playlistId]: String(data.message || "Rescan finished.") }));
      }
    } catch {
      setError("Network error.");
    }
    setBusy(false);
    router.refresh();
  }

  function toggleTrack(trackId: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(trackId)) next.delete(trackId);
      else next.add(trackId);
      return next;
    });
  }

  /** Select all: every track the search is showing (the whole library when it
   *  is not), added to what is already ticked. */
  function selectAllShown() {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const f of visible) next.add(f.id);
      return next;
    });
  }

  /** Deselect shown: the ones on screen only, so a search can clear a slice. */
  function deselectShown() {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const f of visible) next.delete(f.id);
      return next;
    });
  }

  function deselectAll() {
    setSelected(new Set());
  }

  async function saveSelection(playlistId: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/stations/${stationId}/playlists`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ playlistId, mediaIds: Array.from(selected) }),
      });
      if (!res.ok) {
        const data = await res.json();
        setError(data.error || "Save failed.");
      } else {
        // Reflect the save immediately: the card's track count updates and
        // reopening the editor re-checks exactly what was persisted.
        setPls((prev) =>
          prev.map((p) => (p.id === playlistId ? { ...p, mediaIds: Array.from(selected) } : p))
        );
        setEditing(null);
      }
    } catch {
      setError("Network error.");
    }
    setBusy(false);
    router.refresh();
  }

  return (
    <div className="space-y-4">
      {error ? <Alert>{error}</Alert> : null}

      <form onSubmit={createPl} className="flex flex-wrap gap-2">
        <input
          className="input !w-auto flex-1"
          placeholder="New playlist name (e.g. Night Mix)"
          value={name}
          maxLength={60}
          onChange={(e) => setName(e.target.value)}
        />
        <button className="btn btn-primary !py-2" disabled={busy || !name.trim()}>
          Create
        </button>
      </form>

      {pls.length === 0 ? (
        <p className="text-sm text-muted">No playlists yet.</p>
      ) : (
        <div className="space-y-3">
          {pls.map((pl) => (
            <div key={pl.id} className="rounded-lg border border-edge bg-raised p-4">
              <div className="flex items-center justify-between gap-3">
                <span className="flex min-w-0 items-center gap-2 font-semibold">
                  {pl.name}
                  <span className="rounded bg-raised px-1.5 py-0.5 text-xs font-normal text-muted">
                    {pl.mediaIds?.length ?? 0} track{(pl.mediaIds?.length ?? 0) === 1 ? "" : "s"}
                  </span>
                </span>
                <div className="flex gap-2">
                  <button
                    className="btn btn-ghost !py-1 !px-2 !text-xs"
                    onClick={() => {
                      if (editing === pl.id) setEditing(null);
                      else {
                        setEditing(pl.id);
                        // Pre-check what the playlist already contains — an
                        // always-empty selection made saved tracks look lost.
                        setSelected(new Set(pl.mediaIds ?? []));
                        // A search left over from another playlist would hide
                        // tracks this one contains.
                        setQuery("");
                      }
                    }}
                  >
                    {editing === pl.id ? "Close" : "Edit tracks"}
                  </button>
                  <button
                    className="btn btn-danger !py-1 !px-2 !text-xs"
                    onClick={() => removePl(pl.id)}
                  >
                    Delete
                  </button>
                </div>
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-2 text-xs text-muted">
                  Play order
                  <select
                    className="input !w-auto !py-1 !text-xs"
                    aria-label={`Play order for ${pl.name}`}
                    value={parsePlaylistMode(pl.playbackMode)}
                    disabled={busy}
                    title={playlistModeHint(parsePlaylistMode(pl.playbackMode))}
                    onChange={(e) => setPlayOrder(pl.id, e.target.value)}
                  >
                    {PLAYLIST_MODES.map((m) => (
                      <option key={m || "auto"} value={m} title={playlistModeHint(m)}>
                        {playlistModeLabel(m)}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  className="btn btn-ghost !py-1 !px-2 !text-xs"
                  type="button"
                  disabled={busy}
                  title="Re-read the media folder, drop tracks whose file is gone, and rebuild the AutoDJ queue from this playlist"
                  onClick={() => rescanPl(pl.id)}
                >
                  Rescan
                </button>
                <span className="text-xs text-muted">{playlistModeHint(parsePlaylistMode(pl.playbackMode))}</span>
              </div>

              {notes[pl.id] ? <p className="mt-2 text-xs text-muted">{notes[pl.id]}</p> : null}

              {editing === pl.id ? (
                <div className="mt-3 space-y-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      className="input !py-1.5 !text-sm min-w-40 flex-1"
                      placeholder="Search tracks…"
                      value={query}
                      maxLength={80}
                      aria-label="Search tracks"
                      onChange={(e) => setQuery(e.target.value)}
                    />
                    <button
                      className="btn btn-ghost !py-1 !px-2 !text-xs"
                      type="button"
                      disabled={visible.length === 0}
                      title={
                        searching
                          ? "Tick every track the search is showing"
                          : "Tick every track in the library"
                      }
                      onClick={selectAllShown}
                    >
                      {searching ? `Select all shown (${visible.length})` : "Select all"}
                    </button>
                    {searching ? (
                      <button
                        className="btn btn-ghost !py-1 !px-2 !text-xs"
                        type="button"
                        disabled={visible.length === 0}
                        title="Untick every track the search is showing"
                        onClick={deselectShown}
                      >
                        Deselect shown
                      </button>
                    ) : null}
                    <button
                      className="btn btn-ghost !py-1 !px-2 !text-xs"
                      type="button"
                      disabled={selected.size === 0}
                      title="Untick every track, including ones the search is hiding"
                      onClick={deselectAll}
                    >
                      Deselect all
                    </button>
                  </div>
                  <div className="max-h-56 overflow-auto rounded border border-edge bg-background p-2">
                    {allFiles.length === 0 ? (
                      <p className="p-2 text-sm text-muted">Upload tracks first.</p>
                    ) : visible.length === 0 ? (
                      <p className="p-2 text-sm text-muted">
                        No tracks match “{query.trim()}”. None is ticked or unticked by the search.
                      </p>
                    ) : (
                      visible.map((f) => (
                        <label
                          key={f.id}
                          className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-raised"
                        >
                          <input
                            type="checkbox"
                            checked={selected.has(f.id)}
                            onChange={() => toggleTrack(f.id)}
                          />
                          <span className="flex-1 truncate">
                            {f.title || "Untitled"}
                            {f.artist ? (
                              <span className="text-muted"> — {f.artist}</span>
                            ) : null}
                          </span>
                        </label>
                      ))
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      className="btn btn-primary !py-1.5 !text-sm"
                      disabled={busy}
                      onClick={() => saveSelection(pl.id)}
                    >
                      Save {selected.size} track{selected.size === 1 ? "" : "s"}
                    </button>
                    <span className="text-xs text-muted">
                      Selection replaces the playlist contents.
                      {` ${allFiles.length} in the library`}
                      {searching ? `, ${visible.length} shown` : ""}
                      {`. ${selected.size} ticked.`}
                    </span>
                  </div>
                </div>
              ) : null}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
