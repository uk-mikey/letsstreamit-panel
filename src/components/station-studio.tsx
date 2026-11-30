"use client";

import { useEffect, useRef, useState } from "react";
import { Alert, Field } from "@/components/ui";
import type { StudioState, HandoverStatus } from "@/lib/studio-shared";
import { BrowserGoLive } from "@/components/browser-go-live";
import { HeadingIcon } from "@/components/heading-icon";

export function StationStudio({ stationId, userId, canManage }: { stationId: string; userId: string; canManage: boolean }) {
  const [state, setState] = useState<StudioState>({ handovers: [], cues: [] });
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [title, setTitle] = useState("");
  const [cue, setCue] = useState("");
  const [mic, setMic] = useState(false);
  const [micBusy, setMicBusy] = useState(false);
  const [level, setLevel] = useState(0);
  const [peak, setPeak] = useState(0);
  const [micError, setMicError] = useState("");
  const audio = useRef<{ stream: MediaStream; context: AudioContext; frame: number } | null>(null);
  const mounted = useRef(true);
  const requestVersion = useRef(0);
  const endpoint = `/api/stations/${stationId}/studio`;

  function stopMic() {
    const current = audio.current;
    if (current) {
      cancelAnimationFrame(current.frame);
      current.stream.getTracks().forEach((t) => t.stop());
      void current.context.close();
      audio.current = null;
    }
    setMic(false); setLevel(0); setPeak(0);
  }
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const current = audio.current;
      if (current) {
        cancelAnimationFrame(current.frame);
        current.stream.getTracks().forEach((t) => t.stop());
        void current.context.close();
        audio.current = null;
      }
    };
  }, []);
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const controller = new AbortController();
    async function refresh() {
      const version = ++requestVersion.current;
      try {
        const response = await fetch(endpoint, { cache: "no-store", signal: controller.signal });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Studio could not be loaded.");
        if (!cancelled && version === requestVersion.current) { setState(data); setLoaded(true); setError(""); }
      } catch (e) {
        if (!cancelled && version === requestVersion.current) setError(e instanceof Error ? e.message : "Connection failed.");
      } finally {
        if (!cancelled) timer = setTimeout(refresh, 5000);
      }
    }
    void refresh();
    return () => { cancelled = true; clearTimeout(timer); controller.abort(); };
  }, [endpoint]);

  async function action(payload: { action: string; title?: string; body?: string; id?: string; status?: HandoverStatus }) {
    setBusy(true); setError("");
    const version = ++requestVersion.current;
    try {
      const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Action failed.");
      if (version === requestVersion.current) setState(data);
      if (payload.action === "join") setTitle("");
      if (payload.action === "cue") setCue("");
    } catch (e) { setError(e instanceof Error ? e.message : "Connection failed."); }
    finally { setBusy(false); }
  }
  async function startMic() {
    setMicBusy(true); setMicError("");
    let stream: MediaStream | null = null;
    let context: AudioContext | null = null;
    try {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) throw new Error("Microphone checks require HTTPS or localhost.");
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      if (!mounted.current) { stream.getTracks().forEach((t) => t.stop()); return; }
      context = new AudioContext();
      await context.resume();
      if (!mounted.current) { stream.getTracks().forEach((t) => t.stop()); await context.close(); return; }
      const analyser = context.createAnalyser(); analyser.fftSize = 2048;
      context.createMediaStreamSource(stream).connect(analyser);
      // No connection to destination: this test never plays or broadcasts the mic.
      const samples = new Float32Array(analyser.fftSize);
      audio.current = { stream, context, frame: 0 };
      setMic(true);
      let last = 0;
      function tick(now: number) {
        const current = audio.current;
        if (!current) return;
        if (now - last > 100) {
          analyser.getFloatTimeDomainData(samples);
          let sum = 0; let max = 0;
          for (const sample of samples) { sum += sample * sample; max = Math.max(max, Math.abs(sample)); }
          const db = 20 * Math.log10(Math.max(Math.sqrt(sum / samples.length), 0.000001));
          setLevel(Math.max(0, Math.min(100, (db + 60) / 60 * 100))); setPeak(max); last = now;
        }
        current.frame = requestAnimationFrame(tick);
      }
      audio.current.frame = requestAnimationFrame(tick);
    } catch (e) {
      stream?.getTracks().forEach((t) => t.stop());
      if (context && context.state !== "closed") await context.close();
      setMicError(e instanceof Error ? e.message : "Microphone unavailable.");
    } finally { if (mounted.current) setMicBusy(false); }
  }
  return (
    <div className="space-y-6">
      {/* Browser go-live: a microphone, no encoder to install. Deliberately the
          first thing on the page — it is why a phone DJ opens the Studio. */}
      <BrowserGoLive stationId={stationId} />
      <div className="rounded-2xl border border-ember/40 bg-gradient-to-br from-ember/10 to-panel p-6 sm:p-8">
        <span className="badge badge-ember">Private crew workspace</span>
        <h2 className="mt-3 flex items-center gap-2 text-3xl font-bold tracking-tight"><HeadingIcon icon="🎛️" className="text-2xl" />Good shows start backstage.</h2>
        <p className="mt-3 max-w-2xl text-sm leading-relaxed text-muted">Coordinate the next presenter, send producer cues, and check your microphone before going live. Shared updates refresh every five seconds. Nothing here changes the on-air source.</p>
      </div>
      {error ? <Alert>{error}</Alert> : null}
      <div className="grid gap-6 lg:grid-cols-2">
        <section className="card p-6">
          <h3 className="flex items-center gap-2 text-lg font-bold"><HeadingIcon icon="✅" />01 / Handover checklist</h3>
          <p className="mt-2 text-sm text-muted">One active slot per crew member. Ready means self-reported readiness, not a tested encoder connection.</p>
          <form className="mt-4 space-y-3" onSubmit={(e) => { e.preventDefault(); void action({ action: "join", title }); }}>
            <Field label="Your next show"><input className="input w-full" required maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Midnight selections" /></Field>
            <button className="btn btn-primary" disabled={busy || !loaded || !title.trim()}>Join queue</button>
          </form>
          <ol className="mt-5 space-y-3">
            {state.handovers.map((h, index) => (
              <li key={h.id} className="rounded-xl border border-edge bg-raised p-4">
                <div className="flex items-start justify-between gap-3"><div><span className="text-xs font-bold text-ember">{String(index + 1).padStart(2, "0")}</span><h4 className="mt-1 font-semibold">{h.title}</h4><p className="text-xs text-muted">{h.author || "Crew"}</p></div><span className={`badge ${h.status === "ready" ? "badge-ok" : "badge-stopped"}`}>{h.status}</span></div>
                {canManage || h.userId === userId ? <div className="mt-3 flex flex-wrap gap-2"><button className="btn btn-ghost !text-xs" disabled={busy} onClick={() => void action({ action: "status", id: h.id, status: h.status === "ready" ? "queued" : "ready" })}>{h.status === "ready" ? "Not ready" : "Mark ready"}</button><button className="btn btn-ghost !text-xs" disabled={busy} onClick={() => void action({ action: "status", id: h.id, status: "completed" })}>Finish / leave</button></div> : null}
              </li>
            ))}
          </ol>
          {!state.handovers.length ? <p className="mt-5 text-sm text-muted">{loaded ? "The queue is clear. Add your next show." : "Loading crew queue…"}</p> : null}
        </section>
        <section className="card p-6">
          <h3 className="flex items-center gap-2 text-lg font-bold"><HeadingIcon icon="💬" />02 / Producer cue channel</h3>
          <p className="mt-2 text-sm text-muted">Private text cues for this station’s owner and accepted DJs. Cues expire after seven days; the latest 50 appear here.</p>
          <div className="mt-4 max-h-80 space-y-3 overflow-y-auto" aria-live="polite" aria-label="Crew cues">
            {state.cues.map((c) => <div key={c.id} className="rounded-xl border border-edge bg-raised p-3"><div className="flex justify-between gap-2 text-xs text-muted"><strong>{c.author}</strong><time dateTime={c.createdAt}>{new Date(c.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time></div><p className="mt-2 whitespace-pre-wrap break-words text-sm">{c.body}</p></div>)}
            {!state.cues.length ? <p className="py-6 text-sm text-muted">No cues yet.</p> : null}
          </div>
          <form className="mt-4 space-y-3" onSubmit={(e) => { e.preventDefault(); void action({ action: "cue", body: cue }); }}><Field label="Send a cue"><textarea className="input w-full" required maxLength={400} rows={3} value={cue} onChange={(e) => setCue(e.target.value)} placeholder="Station ID after this track. Next DJ: stand by." /></Field><button className="btn btn-primary" disabled={busy || !loaded || !cue.trim()}>Send privately</button></form>
        </section>
        <section className="card p-6">
          <h3 className="flex items-center gap-2 text-lg font-bold"><HeadingIcon icon="🎤" />03 / Local microphone soundcheck</h3>
          <p className="mt-2 text-sm text-muted">Audio stays in your browser. No recording, monitoring playback, upload, or broadcast. This checks microphone levels only, not your encoder or network.</p>
          {micError ? <div className="mt-4"><Alert>{micError}</Alert></div> : null}
          <div className="mt-5 h-5 overflow-hidden rounded-full bg-raised" role="meter" aria-label="Microphone level" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(level)}><div className={`h-full transition-all ${peak >= 0.98 ? "bg-flame" : "bg-ok"}`} style={{ width: `${level}%` }} /></div>
          <p className="mt-3 text-sm font-semibold" aria-live="polite">{!mic ? "Microphone off" : peak >= 0.98 ? "Clipping risk — lower your input gain" : level < 15 ? "Very quiet — speak or check your input" : "Signal detected — keep headroom"}</p>
          <button className="btn btn-ghost mt-4" disabled={micBusy} onClick={() => mic ? stopMic() : void startMic()}>{micBusy ? "Requesting microphone…" : mic ? "Stop soundcheck" : "Start soundcheck"}</button>
        </section>
        <section className="card p-6">
          <h3 className="flex items-center gap-2 text-lg font-bold"><HeadingIcon icon="📝" />04 / Timestamped tracklist</h3>
          <p className="mt-2 text-sm leading-relaxed text-muted">Export the last seven days of recorded now-playing metadata as a spreadsheet-safe CSV: UTC timestamp, artist, title, and source. Up to 10,000 entries, oldest first. This is a programming log, not a guarantee of licensing compliance.</p>
          <a className="btn btn-ghost mt-5" href={`/api/stations/${stationId}/tracklist`}>Download tracklist CSV ↓</a>
        </section>
      </div>
    </div>
  );
}
