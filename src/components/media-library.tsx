"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Alert } from "@/components/ui";

type FileRow = {
  id: string;
  title: string | null;
  artist: string | null;
  album?: string;
  duration: number | null;
  sizeBytes: number | null;
  path: string;
};

function fmtDuration(sec: number | null) {
  if (!sec && sec !== 0) return "—";
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

function fmtSize(bytes: number | null) {
  if (!bytes) return "—";
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** The station's upload budget, as checked by `src/lib/media-guard.ts`. */
export type MediaQuota = {
  usedBytes: number;
  limitBytes: number;
  freeBytes: number | null;
  fileLimitBytes: number;
};

function fmtBytes(bytes: number): string {
  const mb = 1024 * 1024;
  if (bytes >= 1024 ** 4) return `${(bytes / 1024 ** 4).toFixed(2)} TB`;
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= mb) return `${(bytes / mb).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${Math.max(0, Math.round(bytes))} B`;
}

export function MediaLibrary({
  stationId,
  initialFiles,
  quota,
}: {
  stationId: string;
  initialFiles: FileRow[];
  quota?: MediaQuota | null;
}) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<FileRow[]>(initialFiles);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const [audioKey, setAudioKey] = useState(0);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editArtist, setEditArtist] = useState("");
  const [saving, setSaving] = useState(false);
  const [editAlbum, setEditAlbum] = useState("");
  const [artwork, setArtwork] = useState("");
  const [embedded, setEmbedded] = useState(false);
  const [rescanning, setRescanning] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const visible = files.filter((f) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return `${f.title ?? ""} ${f.artist ?? ""} ${f.path}`.toLowerCase().includes(q);
  });

  function startRename(f: FileRow) {
    setEditing(f.id);
    setEditTitle(f.title ?? "");
    setEditArtist(f.artist ?? "");
    setEditAlbum(f.album || ""); setArtwork(""); setEmbedded(false);
  }

  async function saveRename(id: string) {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/stations/${stationId}/media/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: editTitle, artist: editArtist, ...(embedded ? { embedded: true, ...(editAlbum ? { album: editAlbum } : {}), ...(artwork ? { artwork } : {}) } : {}) }),
      });
      const data = await res.json();
      if (!res.ok) { setError(data.error || "Tag edit failed."); return; }
      else setFiles((prev) => prev.map((f) => (f.id === id ? { ...f, ...data.file } : f)));
    } catch {
      setError("Network error.");
      return;
    } finally { setSaving(false); }
    setEditing(null);
    router.refresh();
  }

  async function upload(list: FileList) {
    setBusy(true);
    setError(null);
    for (const file of Array.from(list)) {
      setProgress(`Uploading ${file.name}…`);
      try {
        const fd = new FormData();
        fd.append("file", file);
        const res = await fetch(`/api/stations/${stationId}/media`, { method: "POST", body: fd });
        // A proxy error page (413, 502) is not JSON: parse defensively so the
        // real failure is shown instead of a misleading "Network error".
        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.file) {
          setError(data?.error || `Failed to upload ${file.name} (HTTP ${res.status}).`);
          break;
        }
        setFiles((prev) => [...prev, data.file]);
      } catch {
        setError(`Network error while uploading ${file.name}`);
        break;
      }
    }
    setProgress(null);
    setBusy(false);
    if (inputRef.current) inputRef.current.value = "";
    router.refresh();
  }

  async function remove(id: string) {
    try {
      const res = await fetch(`/api/stations/${stationId}/media/${id}`, { method: "DELETE" });
      if (res.ok) {
        setFiles((prev) => prev.filter((f) => f.id !== id));
        if (playing === id) setPlaying(null);
      }
    } catch {
      setError("Delete failed.");
    }
    router.refresh();
  }

  /**
   * Bring the library in step with the media folder: files added over FTP (or
   * on disk) are imported and the AutoDJ queue is rebuilt so they can go on
   * air. Reports how many files changed, not merely that a scan ran.
   */
  async function rescan() {
    setRescanning(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/stations/${stationId}/media/rescan`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Rescan failed.");
        return;
      }
      setNotice(data.message || "Rescan finished.");
      // Reload the list from the server so the table matches what was found.
      const list = await fetch(`/api/stations/${stationId}/media`);
      if (list.ok) {
        const payload = await list.json();
        if (Array.isArray(payload.files)) setFiles(payload.files);
      }
    } catch {
      setError("Network error while rescanning.");
    } finally {
      setRescanning(false);
    }
    router.refresh();
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <input
          ref={inputRef}
          type="file"
          multiple
          accept=".mp3,.ogg,.opus,.flac,.m4a,.aac,.wav,audio/*"
          className="hidden"
          onChange={(e) => e.target.files && upload(e.target.files)}
        />
        <button
          className="btn btn-primary !py-1.5 !text-sm"
          disabled={busy}
          onClick={() => inputRef.current?.click()}
        >
          {busy ? "Uploading…" : "↑ Upload music"}
        </button>
        <button
          className="btn btn-ghost !py-1.5 !text-sm"
          disabled={busy || rescanning}
          onClick={rescan}
          title="Import files added to the media folder (e.g. over FTP) and refresh the AutoDJ queue"
        >
          {rescanning ? "Rescanning…" : "⟳ Rescan files"}
        </button>
        {progress ? <span className="text-xs text-muted">{progress}</span> : null}
        <input
          className="input !py-1.5 !text-sm ml-auto w-40 sm:w-56"
          placeholder="Search library…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="Search library"
        />
        <span className="text-xs text-muted">MP3 · OGG · FLAC · M4A · WAV · AAC</span>
      </div>

      {quota ? (
        <p className="text-xs text-muted">
          {fmtBytes(quota.usedBytes)} of {fmtBytes(quota.limitBytes)} used ·{" "}
          {fmtBytes(Math.max(0, quota.limitBytes - quota.usedBytes))} left · up to {fmtBytes(quota.fileLimitBytes)} per
          file
          {quota.freeBytes == null ? null : ` · ${fmtBytes(quota.freeBytes)} free on disk`}
        </p>
      ) : null}

      {error ? <Alert>{error}</Alert> : null}
      {notice ? <Alert kind="ok">{notice}</Alert> : null}

      {playing ? (
        <div className="rounded-lg border border-edge bg-raised p-3">
          <audio
            key={audioKey}
            src={`/api/stations/${stationId}/media/${playing}`}
            controls
            autoPlay
            className="w-full"
            onEnded={() => setPlaying(null)}
          />
        </div>
      ) : null}

      {visible.length === 0 ? (
        <p className="rounded-lg border border-dashed border-edge-strong px-4 py-8 text-center text-sm text-muted">
          {files.length === 0
            ? "No tracks yet. Upload some music (or drop files in via FTP) and AutoDJ will play it on air."
            : "No tracks match your search."}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="data">
            <thead>
              <tr>
                <th>Title</th>
                <th>Artist</th>
                <th>Length</th>
                <th>Size</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {visible.map((f) =>
                editing === f.id ? (
                  <tr key={f.id}>
                    <td colSpan={5}>
                      <div className="flex flex-wrap items-end gap-2 py-1">
                        <label className="flex flex-col gap-1 text-xs text-muted">
                          Title
                          <input
                            className="input !py-1 !text-sm w-48"
                            value={editTitle}
                            maxLength={200}
                            autoFocus
                            onChange={(e) => setEditTitle(e.target.value)}
                          />
                        </label>
                        <label className="flex flex-col gap-1 text-xs text-muted">
                          Artist
                          <input
                            className="input !py-1 !text-sm w-40"
                            value={editArtist}
                            maxLength={200}
                            onChange={(e) => setEditArtist(e.target.value)}
                          />
                        </label>
                        {f.path.toLowerCase().endsWith(".mp3") ? <><label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={embedded} onChange={(e) => setEmbedded(e.target.checked)} />Write tags inside MP3</label>{embedded ? <><label className="text-xs">Album (blank preserves current)<input className="input" value={editAlbum} maxLength={200} onChange={(e) => setEditAlbum(e.target.value)} /></label><label className="text-xs">Cover PNG/JPEG (2 MB)<input type="file" accept="image/png,image/jpeg" onChange={(e) => { const image = e.target.files?.[0]; if (!image) return; if (image.size > 2 * 1024 * 1024) { setError("Cover must be under 2 MB."); return; } const reader = new FileReader(); reader.onload = () => setArtwork(String(reader.result)); reader.readAsDataURL(image); }} /></label></> : null}</> : null}
                        <p className="basis-full text-xs text-muted">Listener preview: {editArtist ? `${editArtist} — ` : ""}{editTitle || "Untitled"}. Embedded edits apply next time the file is opened, not midway through playback.</p>
                        <button
                          className="btn btn-primary !py-1 !px-3 !text-xs"
                          disabled={saving}
                          onClick={() => saveRename(f.id)}
                        >
                          {saving ? "Saving…" : "Save metadata"}
                        </button>
                        <button
                          className="btn btn-ghost !py-1 !px-3 !text-xs"
                          onClick={() => setEditing(null)}
                        >
                          Cancel
                        </button>
                      </div>
                    </td>
                  </tr>
                ) : (
                  <tr key={f.id}>
                    <td className="font-medium">{f.title || "Untitled"}</td>
                    <td className="text-muted">{f.artist || "—"}</td>
                    <td className="font-mono text-xs">{fmtDuration(f.duration)}</td>
                    <td className="text-muted">{fmtSize(f.sizeBytes)}</td>
                    <td>
                      <div className="flex justify-end gap-2">
                        <button
                          className="btn btn-ghost !py-1 !px-2 !text-xs"
                          onClick={() => {
                            if (playing === f.id) setAudioKey((k) => k + 1);
                            else setPlaying(f.id);
                          }}
                        >
                          {playing === f.id ? "Stop" : "Play"}
                        </button>
                        <button
                          className="btn btn-ghost !py-1 !px-2 !text-xs"
                          onClick={() => startRename(f)}
                        >
                          Edit tags
                        </button>
                        <a
                          className="btn btn-ghost !py-1 !px-2 !text-xs"
                          href={`/api/stations/${stationId}/media/${f.id}?download=1`}
                          download
                        >
                          Download
                        </a>
                        <button
                          className="btn btn-danger !py-1 !px-2 !text-xs"
                          onClick={() => remove(f.id)}
                        >
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                )
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
