"use client";

import { useEffect, useState } from "react";
import { Alert, CopyButton } from "@/components/ui";
import { VideoPlayer } from "@/components/video-player";

type VideoStatus = {
  name: string;
  streamKey: string | null;
  rtmpPort: number;
  ingestUp: boolean;
  ingestError: string | null;
  avail: { mediamtx: boolean; ffmpeg: boolean };
  testSignal: boolean;
  live: boolean;
  viewers: number;
  width: number | null;
  height: number | null;
};

/**
 * "Go live" console for a video station: the exact OBS settings, a live
 * preview, viewer count, and a one-click ffmpeg test signal that proves the
 * whole pipeline without a camera.
 */
export function VideoBroadcast({
  stationId,
  accent,
  origin,
  initialLive,
}: {
  stationId: string;
  accent: string;
  origin: string;
  initialLive?: boolean;
}) {
  const [data, setData] = useState<VideoStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const res = await fetch(`/api/stations/${stationId}/video`, { cache: "no-store" });
        if (!res.ok) return;
        const next = (await res.json()) as VideoStatus;
        if (alive) setData(next);
      } catch {
        /* transient */
      }
    };
    tick();
    const iv = setInterval(tick, 5000);
    return () => {
      alive = false;
      clearInterval(iv);
    };
  }, [stationId]);

  async function act(action: string) {
    setBusy(action);
    setMsg(null);
    try {
      const res = await fetch(`/api/stations/${stationId}/video`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const out = await res.json();
      if (!res.ok) setMsg({ kind: "error", text: out.error || "Action failed." });
      else setMsg({ kind: "ok", text: out.message || "Done." });
    } catch {
      setMsg({ kind: "error", text: "Network error." });
    }
    setBusy(null);
  }

  const server = origin.replace(/^https?:\/\//, "");
  const rtmpServer = `rtmp://${server}:${data?.rtmpPort ?? 1935}`;

  return (
    <div className="space-y-5">
      <div className="grid gap-5 lg:grid-cols-2">
        <VideoPlayer stationId={stationId} accent={accent} initialLive={initialLive} />

        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-2 text-center">
            <div className="rounded-lg bg-raised p-3">
              <div className="text-lg font-bold">{data?.viewers ?? 0}</div>
              <div className="text-[11px] uppercase tracking-wide text-muted">viewers</div>
            </div>
            <div className="rounded-lg bg-raised p-3">
              <div className="text-lg font-bold">
                {data?.width && data?.height ? `${data.width}×${data.height}` : "—"}
              </div>
              <div className="text-[11px] uppercase tracking-wide text-muted">resolution</div>
            </div>
            <div className="rounded-lg bg-raised p-3">
              <div
                className={`text-lg font-bold ${data?.live ? "text-ok" : ""}`}
              >
                {data?.live ? "ON" : "OFF"}
              </div>
              <div className="text-[11px] uppercase tracking-wide text-muted">on air</div>
            </div>
          </div>

          {data && !data.ingestUp ? (
            <Alert>{data.ingestError ?? "The video ingest server is not running."}</Alert>
          ) : null}

          <div className="space-y-3 rounded-xl border border-white/10 bg-raised p-4">
            <h3 className="text-sm font-bold uppercase tracking-wider text-muted">
              OBS — Custom service
            </h3>
            <Field label="Server" value={rtmpServer} />
            <Field label="Stream key" value={data?.streamKey ?? "…"} secret />
            <p className="text-xs leading-relaxed text-muted">
              In OBS: <strong className="text-foreground">Settings → Stream</strong>, choose{" "}
              <strong className="text-foreground">Custom…</strong>, paste the server and the
              stream key, then <strong className="text-foreground">Go Live</strong>. Keep the
              encoder at H.264 + AAC for the smoothest playback. The stream key is the only
              thing that identifies your show — rotate it if it ever leaks.
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                className="btn btn-ghost !py-1.5 !text-xs"
                disabled={busy !== null}
                onClick={() => act("rotate-key")}
              >
                {busy === "rotate-key" ? "Rotating…" : "Rotate stream key"}
              </button>
              <button
                className="btn btn-ghost !py-1.5 !text-xs"
                disabled={busy !== null}
                onClick={() => act("restart-ingest")}
              >
                {busy === "restart-ingest" ? "Restarting…" : "Restart ingest server"}
              </button>
            </div>
          </div>

          <div className="space-y-2 rounded-xl border border-white/10 bg-raised p-4">
            <h3 className="text-sm font-bold uppercase tracking-wider text-muted">
              Test without a camera
            </h3>
            <p className="text-xs leading-relaxed text-muted">
              Publishes an ffmpeg-generated test pattern to this station&apos;s own RTMP path.
              Use it to confirm the camera, encoder and player all work before a real show.
            </p>
            <button
              className={data?.testSignal ? "btn btn-danger !py-1.5 !text-xs" : "btn btn-primary !py-1.5 !text-xs"}
              disabled={busy !== null || !data?.avail.ffmpeg}
              onClick={() => act(data?.testSignal ? "testsignal-stop" : "testsignal-start")}
            >
              {busy?.startsWith("testsignal")
                ? busy === "testsignal-stop"
                  ? "Stopping…"
                  : "Starting…"
                : data?.testSignal
                  ? "Stop test signal"
                  : "Start test signal"}
            </button>
            {data && !data.avail.ffmpeg ? (
              <p className="text-xs text-[#ff8a80]">
                ffmpeg is not installed on this server — re-run the installer to add it.
              </p>
            ) : null}
          </div>

          {msg ? <Alert kind={msg.kind}>{msg.text}</Alert> : null}
        </div>
      </div>
    </div>
  );
}

function Field({ label, value, secret }: { label: string; value: string; secret?: boolean }) {
  const [shown, setShown] = useState(false);
  return (
    <div className="space-y-1">
      <span className="text-[11px] uppercase tracking-wider text-muted">{label}</span>
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded bg-background px-2 py-1 font-mono text-xs">
          {secret && !shown ? "•".repeat(Math.min(value.length, 32)) : value}
        </code>
        <CopyButton value={value} />
        {secret ? (
          <button
            type="button"
            className="btn btn-ghost !py-1 !px-2 !text-xs"
            onClick={() => setShown((s) => !s)}
          >
            {shown ? "Hide" : "Show"}
          </button>
        ) : null}
      </div>
    </div>
  );
}
