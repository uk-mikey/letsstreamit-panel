"use client";

import { useEffect, useState } from "react";
import { Alert } from "@/components/ui";
import { HeadingIcon } from "@/components/heading-icon";

type Voice = { id: string; name: string };

/**
 * AI liner studio (feature 5) — type a line, pick a voice and it becomes a
 * voice track in the rotation, ready for the AutoDJ to air.
 */
export function LinerStudio({ stationId }: { stationId: string }) {
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [voices, setVoices] = useState<Voice[]>([]);
  const [voiceId, setVoiceId] = useState("");
  const [text, setText] = useState("");
  const [label, setLabel] = useState("");
  const [interval, setIntervalTracks] = useState("5");
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await fetch(`/api/stations/${stationId}/liners`);
        const data = (await res.json()) as {
          configured?: boolean;
          voices?: Voice[];
          defaultVoiceId?: string | null;
        };
        if (!alive) return;
        setConfigured(!!data.configured);
        setVoices(data.voices || []);
        setVoiceId(data.defaultVoiceId || data.voices?.[0]?.id || "");
      } catch {
        if (alive) setConfigured(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [stationId]);

  async function generate(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch(`/api/stations/${stationId}/liners`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, voiceId, label, intervalTracks: Number(interval) || 5 }),
      });
      const data = (await res.json()) as { file?: string; error?: string };
      if (!res.ok) setMsg({ kind: "err", text: data.error || "Could not generate that liner." });
      else {
        setMsg({ kind: "ok", text: `Liner added as a voice track (${data.file}).` });
        setText("");
        setLabel("");
      }
    } catch {
      setMsg({ kind: "err", text: "Network error — try again." });
    }
    setBusy(false);
  }

  return (
    <div className="card p-6">
      <h2 className="flex items-center gap-2 font-bold">
        <HeadingIcon icon="🎙️" />
        AI liner studio
      </h2>
      <p className="mt-1 text-sm text-muted">
        Write a line and we&apos;ll synthesize it as an MP3, file it in your media library and add
        it to the voice-track rotation — no microphone needed.
      </p>

      {configured === false ? (
        <p className="mt-3 text-sm text-muted">
          Not configured yet. Add <span className="code">ELEVENLABS_API_KEY</span> (and optionally{" "}
          <span className="code">ELEVENLABS_VOICE_ID</span>) on the AI voice providers card in Admin → Integrations
          to switch it on.
        </p>
      ) : null}

      {configured ? (
        <form onSubmit={generate} className="mt-4 space-y-3">
          {msg ? <Alert kind={msg.kind === "ok" ? "ok" : undefined}>{msg.text}</Alert> : null}
          <label className="block">
            <span className="mb-1 block text-sm font-semibold">What should the voice say?</span>
            <textarea
              className="input min-h-20"
              value={text}
              onChange={(e) => setText(e.target.value)}
              maxLength={500}
              placeholder="You're listening to Midnight Radio — all night, all yours."
              required
            />
          </label>
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="block">
              <span className="mb-1 block text-sm font-semibold">Voice</span>
              <select className="input" value={voiceId} onChange={(e) => setVoiceId(e.target.value)}>
                {voices.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-sm font-semibold">Label (optional)</span>
              <input
                className="input"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                maxLength={80}
                placeholder="Station ID"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-sm font-semibold">Every N tracks</span>
              <input
                className="input"
                type="number"
                min={1}
                max={50}
                value={interval}
                onChange={(e) => setIntervalTracks(e.target.value)}
              />
            </label>
          </div>
          <button className="btn btn-primary" type="submit" disabled={busy || !voiceId}>
            {busy ? "Generating…" : "Generate liner"}
          </button>
        </form>
      ) : null}
    </div>
  );
}
