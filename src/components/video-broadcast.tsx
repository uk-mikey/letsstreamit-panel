"use client";

import { useEffect, useState } from "react";
import { Alert, CopyButton } from "@/components/ui";
import { HeadingIcon } from "@/components/heading-icon";
import { VideoPlayer } from "@/components/video-player";

type VideoStatus = {
  name: string;
  streamKey: string | null;
  engine: "mediamtx" | "srs" | "red5" | "red5free" | "nginx";
  rtmpPort: number;
  /** MediaMTX's SRT ingest port; 0 for an engine that does not speak SRT. */
  srtPort?: number;
  /** Red5 Pro's simple-auth credentials; empty for the other ingests. */
  rtmpQuery: string;
  ingestUp: boolean;
  ingestError: string | null;
  avail: {
    mediamtx: boolean;
    srs: boolean;
    red5: boolean;
    red5free: boolean;
    nginx: boolean;
    ffmpeg: boolean;
  };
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
  // MediaMTX uses the path itself as the app, while SRS, Red5 and nginx serve
  // every stream under `live`. OBS concatenates Server + "/" + Stream key, so
  // the app belongs in the Server field (the key field stays the lss-… stream
  // path). Red5's simple-auth plugin also requires its connection username and
  // password on that app URL, before its round-trip validator sees the publish.
  const rtmpServer =
    data?.engine === "srs" || data?.engine === "nginx" || data?.engine === "red5free"
      ? `rtmp://${server}:${data.rtmpPort}/live`
      : data?.engine === "red5"
        ? `rtmp://${server}:${data.rtmpPort}/live${data.rtmpQuery ? `?${data.rtmpQuery}` : ""}`
        : `rtmp://${server}:${data?.rtmpPort ?? 1935}`;
  // SRT is a second protocol on MediaMTX's own ingest: same paths, one UDP
  // port. OBS takes the whole URL in its Server field (it parses the streamid),
  // so the key is inside it rather than in the key field.
  const srtUrl =
    data?.srtPort && data?.streamKey
      ? `srt://${server}:${data.srtPort}?streamid=publish:${data.streamKey}`
      : null;
  const engineName =
    data?.engine === "red5"
      ? "Red5 Pro"
      : data?.engine === "red5free"
        ? "Red5 Free"
        : data?.engine === "srs"
          ? "SRS"
          : data?.engine === "nginx"
            ? "NGINX RTMP"
            : "MediaMTX";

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
            <h3 className="flex items-center gap-2 text-sm font-bold uppercase tracking-wider text-muted">
              <HeadingIcon icon="🎥" className="text-sm" />
              OBS — Custom service via {engineName}
            </h3>
            <Field label="Server" value={rtmpServer} secret={data?.engine === "red5"} />
            <Field label="Stream key" value={data?.streamKey ?? "…"} secret />
            {srtUrl ? (
              <>
                <Field label="SRT server (instead of RTMP)" value={srtUrl} secret />
                <p className="text-xs leading-relaxed text-muted">
                  SRT retransmits lost packets, so a domestic or mobile uplink keeps its
                  picture where RTMP would freeze. Paste this whole URL into OBS&apos;s{" "}
                  <strong className="text-foreground">Server</strong> field and leave the
                  stream key empty. It uses UDP, so that port has to be open on the host and
                  in the provider&apos;s security group.
                </p>
              </>
            ) : null}
            <p className="text-xs leading-relaxed text-muted">
              In OBS: <strong className="text-foreground">Settings → Stream</strong>, choose{" "}
              <strong className="text-foreground">Custom…</strong>, paste the server and the
              stream key, then <strong className="text-foreground">Go Live</strong>. Keep the
              encoder at H.264 + AAC for the smoothest playback. The stream key is the only
              thing that identifies your show — rotate it if it ever leaks.
            </p>
            {data?.engine === "red5" ? (
              <p className="text-xs leading-relaxed text-muted">
                Red5 Pro&apos;s HLS packager has a 12–30 second delay; that is normal for this
                engine. The Server field also carries Red5&apos;s simple-auth username and
                password, which is why it is masked here but copied correctly by the copy button.
              </p>
            ) : data?.engine === "red5free" ? (
              <p className="text-xs leading-relaxed text-muted">
                Red5 Free accepts RTMP only; the panel bridges it to HLS with ffmpeg. Startup can
                take a few seconds while the first segments are written. Free Red5 has no publish
                authentication, so keep the stream key private and rotate it if it leaks.
              </p>
            ) : null}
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
            <h3 className="flex items-center gap-2 text-sm font-bold uppercase tracking-wider text-muted">
              <HeadingIcon icon="🧪" className="text-sm" />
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
