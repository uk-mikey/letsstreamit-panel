"use client";
import { useState } from "react";
import { Alert, Field } from "@/components/ui";
import type { Chapter } from "@/lib/programming-shared";
import { HeadingIcon } from "@/components/heading-icon";
export function ReplayChapters({ stationId, episodes }: { stationId: string; episodes: { id: string; title: string; chapters: Chapter[] }[] }) {
  const [selected, setSelected] = useState(episodes[0]?.id || "");
  const [text, setText] = useState(episodes[0]?.chapters.map((c) => `${c.start} | ${c.headline}`).join("\n") || "");
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  return <section className="card p-6"><span className="badge badge-ember">Local archive tools</span><h2 className="mt-3 flex items-center gap-2 text-lg font-bold"><HeadingIcon icon="🎬" />Replay chapters</h2><p className="mt-2 text-sm text-muted">Bookmark tracks, interviews and memorable moments without a transcription service. One line per chapter: seconds | title. Saving replaces the episode’s chapter list; an empty list clears it.</p>
    {message ? <div className="mt-4"><Alert kind={message.ok ? "ok" : "error"}>{message.text}</Alert></div> : null}
    <form className="mt-5 space-y-4" onSubmit={async (e) => { e.preventDefault(); setBusy(true); setMessage(null); try {
      const chapters = text.split("\n").filter((line) => line.trim()).map((line) => { const split = line.indexOf("|"); if (split < 0) throw new Error("Each line needs seconds | title."); const raw = line.slice(0, split).trim(); if (!/^\d+$/.test(raw)) throw new Error("Chapter times must be whole seconds."); return { start: Number(raw), headline: line.slice(split + 1).trim() }; });
      const response = await fetch(`/api/stations/${stationId}/recordings`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "chapters", recordingId: selected, chapters }) });
      const body = await response.json(); if (!response.ok) throw new Error(body.error || "Could not save chapters."); setText(body.chapters.map((c: Chapter) => `${c.start} | ${c.headline}`).join("\n")); setMessage({ ok: true, text: "Chapters saved. They are now shown on the public episode page." });
    } catch (error) { setMessage({ ok: false, text: error instanceof Error ? error.message : "Network error." }); } finally { setBusy(false); } }}>
      <Field label="Episode"><select className="input w-full" value={selected} disabled={busy} onChange={(e) => { setSelected(e.target.value); setText(episodes.find((r) => r.id === e.target.value)?.chapters.map((c) => `${c.start} | ${c.headline}`).join("\n") || ""); setMessage(null); }}>{episodes.map((r) => <option key={r.id} value={r.id}>{r.title}</option>)}</select></Field>
      <Field label="Chapter bookmarks" hint="Example: 120 | Guest interview"><textarea className="input w-full font-mono" rows={6} value={text} onChange={(e) => setText(e.target.value)} /></Field><button className="btn btn-primary" disabled={busy || !selected}>{busy ? "Saving…" : "Save chapters"}</button>
    </form>{!episodes.length ? <p className="mt-4 text-sm text-muted">Record an episode first to create chapters.</p> : null}
  </section>;
}
