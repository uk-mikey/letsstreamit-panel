"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { Alert, Field } from "@/components/ui";
import {
  MAX_DOWNLOAD_BYTES,
  MAX_DOWNLOAD_DESC,
  MAX_DOWNLOAD_TITLE,
} from "@/lib/site-shared";
import type { DownloadView } from "@/lib/downloads";

/**
 * The DJ website's downloads section: the mixes listeners have uploaded, plus
 * the form that puts them there.
 *
 * The form is only rendered for a signed-in listener — an upload carries an
 * account — and the browser refuses an over-sized file before sending it, so the
 * common mistake costs nothing. Everything else (audio-only, magic bytes, per
 * uploader and per station caps, the station's disk budget) is the server's call
 * in src/lib/downloads.ts, and its message is shown here verbatim.
 */
export function SiteDownloads({
  stationId,
  initial,
  signedIn,
  maxLabel,
  returnTo,
}: {
  stationId: string;
  initial: DownloadView[];
  signedIn: boolean;
  /** The per-file cap, pre-formatted for the hint. */
  maxLabel: string;
  /** Where to come back to after signing in. */
  returnTo: string;
}) {
  const [items, setItems] = useState<DownloadView[]>(initial);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [fileName, setFileName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  async function upload(e: React.FormEvent) {
    e.preventDefault();
    const file = fileRef.current?.files?.[0];
    if (!file) {
      setError("Choose an audio file to upload.");
      return;
    }
    if (file.size > MAX_DOWNLOAD_BYTES) {
      setError(`Mixes are limited to ${maxLabel} (that file is larger).`);
      return;
    }
    if (!title.trim()) {
      setError("Give your mix a title.");
      return;
    }

    setBusy(true);
    setError(null);
    setOk(null);
    try {
      const form = new FormData();
      form.set("title", title);
      form.set("description", description);
      form.set("file", file);
      const res = await fetch(`/api/stations/${stationId}/downloads`, { method: "POST", body: form });
      const data = (await res.json().catch(() => null)) as
        | { download?: DownloadView; error?: string }
        | null;
      if (!res.ok || !data?.download) {
        setError(data?.error || "Could not upload that mix.");
      } else {
        setItems((prev) => [data.download as DownloadView, ...prev]);
        setOk("Uploaded — thanks! The station can hide it from the dashboard.");
        setTitle("");
        setDescription("");
        setFileName("");
        if (fileRef.current) fileRef.current.value = "";
      }
    } catch {
      setError("Network error — try again.");
    }
    setBusy(false);
  }

  return (
    <section className="mt-8 rounded-2xl border border-edge bg-panel/75 p-6 backdrop-blur-md">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-bold uppercase tracking-wider text-muted">Downloads</h2>
        <span className="text-xs text-muted">
          Mixes uploaded by listeners · {maxLabel} max per file
        </span>
      </div>

      {items.length === 0 ? (
        <p className="mt-3 text-sm text-muted">
          No mixes yet. Be the first — upload a set for everyone to download.
        </p>
      ) : (
        <ul className="mt-3">
          {items.map((item) => (
            <li
              key={item.id}
              className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-edge py-3 first:border-t-0 first:pt-0"
            >
              <span className="min-w-0">
                <span className="block truncate text-sm font-semibold text-foreground">
                  {item.title}
                </span>
                <span className="block text-xs text-muted">
                  {item.uploaderName} · {item.sizeLabel} ·{" "}
                  {new Date(item.createdAt).toLocaleDateString(undefined, {
                    year: "numeric",
                    month: "short",
                    day: "numeric",
                  })}
                  {item.downloadCount > 0 ? ` · ${item.downloadCount} download${item.downloadCount === 1 ? "" : "s"}` : ""}
                </span>
                {item.description ? (
                  <span className="mt-1 block text-xs text-muted">{item.description}</span>
                ) : null}
              </span>
              <a href={item.url} className="btn btn-ghost" download>
                Download
              </a>
            </li>
          ))}
        </ul>
      )}

      {signedIn ? (
        <form onSubmit={upload} className="mt-5 space-y-3 border-t border-edge pt-5">
          <h3 className="text-sm font-bold">Upload your mix</h3>
          <p className="text-xs text-muted">
            Audio only ({maxLabel} max, up to 3 per account here). The station owner can hide an
            upload, and it stays yours to remove.
          </p>
          {error ? <Alert>{error}</Alert> : null}
          {ok ? <Alert kind="ok">{ok}</Alert> : null}
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Title" hint={`${title.length}/${MAX_DOWNLOAD_TITLE}`}>
              <input
                className="input"
                value={title}
                maxLength={MAX_DOWNLOAD_TITLE}
                placeholder="Friday night set — 12 Nov"
                onChange={(e) => setTitle(e.target.value)}
              />
            </Field>
            <Field label="Audio file" hint={fileName || "MP3, OGG, OPUS, FLAC, M4A, AAC or WAV"}>
              <input
                ref={fileRef}
                type="file"
                className="input"
                accept=".mp3,.ogg,.opus,.flac,.m4a,.aac,.wav,audio/*"
                onChange={(e) => setFileName(e.target.files?.[0]?.name || "")}
              />
            </Field>
          </div>
          <Field label="Notes (optional)" hint={`${description.length}/${MAX_DOWNLOAD_DESC}`}>
            <textarea
              className="input"
              rows={2}
              value={description}
              maxLength={MAX_DOWNLOAD_DESC}
              placeholder="Tracklist, where it was recorded, and so on."
              onChange={(e) => setDescription(e.target.value)}
            />
          </Field>
          <button className="btn btn-primary" type="submit" disabled={busy}>
            {busy ? "Uploading…" : "Upload mix"}
          </button>
        </form>
      ) : (
        <p className="mt-5 border-t border-edge pt-5 text-sm text-muted">
          <Link
            href={`/auth/sign-in?returnTo=${encodeURIComponent(returnTo)}`}
            className="font-semibold text-foreground underline decoration-dotted"
          >
            Sign in
          </Link>{" "}
          to upload your own mix to this page.
        </p>
      )}
    </section>
  );
}
