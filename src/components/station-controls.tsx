"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Alert, Field } from "@/components/ui";
import { DISK_CHOICES_MB, formatDiskMb, HD_BITRATE, HD_HINT } from "@/lib/station-limits";
// The engine vocabulary lives in src/lib/engines.ts (pure, so a client component
// can read it): the create form, the admin dashboard and the installer all name
// the same engines, and none of them can offer a choice the server would not
// store. `AUDIO_ENGINE_CHOICES` is every server a radio can be built on;
// `VIDEO_ENGINE_CHOICES` is the MediaMTX/SRS/Red5 Free/Red5 Pro/NGINX RTMP set a live-video station can use.
import { AUDIO_ENGINE_CHOICES, VIDEO_ENGINE_CHOICES, type EngineStatus } from "@/lib/engines";
import { HeadingIcon } from "@/components/heading-icon";
import {
  presetPlan,
  presetSummary,
  type StationPreset,
} from "@/lib/station-presets";

// Presets offered when creating a radio: how many listeners may tune in at once.
export const LISTEN_SLOT_CHOICES = [25, 50, 100, 250, 500, 1000, 2500, 5000];
// AutoDJ encode bitrates (kbps) — what the Liquidsoap MP3 encoder targets.
export const BITRATE_CHOICES = [32, 64, 96, 128, 192, 256, 320];
// Disk allocations offered at creation (src/lib/station-limits.ts). The empty
// value is a real choice, not a missing one: it means "keep following the
// server-wide media quota", which is what every station did before the field
// existed.
export const DISK_ALLOCATION_DEFAULT = "";
// The streaming engines a radio can be created on. Shoutcast DNAS 2 and the
// legacy 1.9.8 (Classic) are two different servers from two different binary
// trees, so they are two separate choices rather than one "Shoutcast" — and
// Icecast KH and RSAS are further binaries that share Icecast's mounts and status
// pages but not its executable (and, for RSAS, not its config vocabulary); HLS is
// an Icecast origin plus ffmpeg rather than a server binary of its own. The
// list itself is owned by src/lib/engines.ts so this form, the admin engine roll
// call and the installer cannot drift apart; it is re-exported here for the
// callers that already import it from this module.
export const ENGINES = AUDIO_ENGINE_CHOICES;

// The two products this form creates, as the two choices an operator actually
// makes. They are separate because almost nothing is shared between them: a
// radio picks a streaming server, a mount and an encode, while a live-video
// station picks an ingest (MediaMTX, SRS, Red5 Free, Red5 Pro or NGINX RTMP) and has no mount of its own.
// Keeping them in one "station type" dropdown hid that — the engine picker was
// still on screen and merely greyed out for video.
const STATION_KINDS = [
  {
    value: "audio",
    label: "Audio station",
    desc: "Icecast, Icecast KH, RSAS, HLS or Shoutcast, with a mount point and an AutoDJ.",
  },
  {
    value: "video",
    label: "Live video station",
    desc: "Publish from OBS over RTMP to MediaMTX, SRS, Red5 Free or NGINX RTMP; the panel serves the HLS playback (Red5 Free is bridged with ffmpeg).",
  },
];

/** The short status shown beside each engine in the picker. */
function engineStatusShort(status: EngineStatus): string {
  if (status.present) return "installed";
  return status.trouble === "missing" ? "not installed" : "not runnable";
}

/** Why an engine cannot start, in the operator's terms. */
function engineStatusReason(status: EngineStatus): string {
  if (status.trouble === "missing") return `not installed at ${status.binary}`;
  if (status.trouble === "not-executable") {
    return `installed at ${status.binary} but not executable`;
  }
  if (status.trouble === "missing-loader") {
    return `installed at ${status.binary} but its runtime loader${
      status.interpreter ? ` (${status.interpreter})` : ""
    } is missing`;
  }
  return "not runnable";
}

/** A full sentence for the inline warning beside the engine picker. */
function engineUnavailableMessage(status: EngineStatus): string {
  return (
    `${status.label} is ${engineStatusReason(status)}. ` +
    `You can still create this station, but it will not start until the engine is installed or repaired.`
  );
}

/**
 * Create a station. `canEditLimits` is the panel administrator's flag: the
 * listener cap, bitrate, HD sound and disk allocation are engine/plan limits,
 * so an owner sees them at their defaults but cannot set them (the API refuses
 * the same four fields for the same reason, and the Settings tab locks them the
 * same way once the station exists).
 */
export function CreateStationForm({
  canEditLimits,
  engineStatus = [],
  videoEngineStatuses = [],
  assignedEngine,
  owners,
  presets = [],
}: {
  canEditLimits: boolean;
  engineStatus?: EngineStatus[];
  videoEngineStatuses?: EngineStatus[];
  /** Streaming server an admin assigned to this account ("" = free choice). */
  assignedEngine?: string;
  /**
   * Accounts an administrator may build a station for. Present only on
   * Admin → New station: the station belongs to the chosen account, and the
   * operator keeps full access to it through the admin role.
   */
  owners?: { id: string; email: string; name: string | null }[];
  /**
   * Station presets to start from (src/lib/station-presets.ts). The server
   * page passes them in; an empty list simply hides the picker, so a caller
   * that does not offer presets keeps the old blank-station form unchanged.
   */
  presets?: StationPreset[];
}) {
  const router = useRouter();
  const [name, setName] = useState("");
  // "" = blank station, no preset. A preset only adds starter content and a
  // look; the engine, mount, limits and the name below stay this form's answer.
  const [presetId, setPresetId] = useState("");
  const chosenPreset = presets.find((one) => one.id === presetId) ?? null;
  const chosenPlan = chosenPreset ? presetPlan(chosenPreset) : null;
  // "" = this admin's own account, the historical behaviour.
  const [ownerId, setOwnerId] = useState("");
  // An administrator can assign this account a streaming server (Admin →
  // Users). The picker then shows that server as fixed: only a known engine
  // locks the form, and the POST route applies the same rule server-side, so a
  // stale form or a script cannot land the station somewhere else.
  const lockedEngine =
    assignedEngine && ENGINES.some((choice) => choice.value === assignedEngine)
      ? assignedEngine
      : null;
  // Open on an engine this server can actually run: a form that starts on
  // Icecast 2 when only KH is installed makes the first click a dead end.
  const firstAvailable = engineStatus.find(
    (one) => one.present && ENGINES.some((choice) => choice.value === one.id)
  );
  const [engine, setEngine] = useState(lockedEngine ?? firstAvailable?.id ?? "icecast");
  // The same rule for video: start on an ingest this host can run. MediaMTX is
  // the historical default when several are installed or statuses are unavailable.
  const videoStatusById = new Map(videoEngineStatuses.map((one) => [one.id, one]));
  const firstAvailableVideo = VIDEO_ENGINE_CHOICES.find(
    (choice) => videoStatusById.get(choice.value)?.present
  );
  const [videoEngine, setVideoEngine] = useState(
    firstAvailableVideo?.value ?? VIDEO_ENGINE_CHOICES[0].value
  );
  const [kind, setKind] = useState("audio");
  const [mount, setMount] = useState("/stream");
  const [listenSlots, setListenSlots] = useState("100");
  const [bitrate, setBitrate] = useState("128");
  const [autodj, setAutodj] = useState("no");
  // HD sound pins the encode (320 kbps / 48 kHz stereo); the bitrate select is
  // disabled while it is on and shows the value the station will really use.
  const [hd, setHd] = useState("no");
  // Disk allocation for this station's media library. "" = the server default.
  const [disk, setDisk] = useState<string>(DISK_ALLOCATION_DEFAULT);
  const hdOn = hd === "yes";
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const statusById = new Map(engineStatus.map((one) => [one.id, one]));
  const selectedStatus = statusById.get(engine);
  const selectedVideoStatus = videoStatusById.get(videoEngine);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const video = kind === "video";
    // Selecting an unavailable engine must not silently create a station that
    // can only fail at Start. Keep the choice available (the operator may be
    // about to install or repair the engine), but require an explicit warning
    // acknowledgement before the POST.
    const unavailable = video ? selectedVideoStatus : selectedStatus;
    if (unavailable && !unavailable.present) {
      const proceed = window.confirm(
        `${engineUnavailableMessage(unavailable)}\n\nCreate this station anyway?`
      );
      if (!proceed) {
        setBusy(false);
        return;
      }
    }
    // Only an administrator chooses the four limits; an owner's station is
    // created with the server defaults the disabled fields are showing.
    const limits = canEditLimits
      ? {
          maxListeners: Number(listenSlots),
          // HD decides the encode, so the form sends the value the station will
          // actually stream rather than whatever the (disabled) select shows.
          bitrate: hdOn ? HD_BITRATE : Number(bitrate),
          hdAudio: hdOn,
          // null = follow the server-wide media quota.
          diskQuotaMb: disk === DISK_ALLOCATION_DEFAULT ? null : Number(disk),
        }
      : {};
    try {
      const res = await fetch("/api/stations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          // Who owns it: absent for an owner creating their own station, the
          // chosen account when an administrator builds one for somebody.
          ...(ownerId ? { userId: ownerId } : {}),
          // What serves this station: the chosen radio engine, or the chosen
          // video ingest — stored in the same column, never left at an audio
          // default nobody picked.
          engine: video ? videoEngine : engine,
          kind,
          // A video station is fed by RTMP and has no mount; the server forces
          // this anyway, and sending it keeps the form's meaning explicit.
          mount: video ? "/" : mount,
          ...limits,
          autodj: autodj === "yes",
          // Blank (or absent) means a plain station: the server only applies a
          // preset when it is named.
          ...(presetId ? { preset: presetId } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Could not create station.");
        setBusy(false);
        return;
      }
      router.push(`/dashboard/stations/${data.station.id}`);
      router.refresh();
    } catch {
      setError("Network error.");
      setBusy(false);
    }
  }

  // Both DNAS generations are Shoutcast servers: no mount name at all, and the
  // listeners tune in at the root of the port instead of at a path.
  const dnas = engine === "shoutcast" || engine === "shoutcast1";

  return (
    <form onSubmit={submit} className="space-y-3">
      {error ? <Alert>{error}</Alert> : null}
      {owners ? (
        <Field
          label="Owner"
          hint="The account this station belongs to. It appears in their dashboard, and you keep full access to it."
        >
          <select
            className="input"
            value={ownerId}
            onChange={(e) => setOwnerId(e.target.value)}
          >
            <option value="">Me — my own account</option>
            {owners.map((one) => (
              <option key={one.id} value={one.id}>
                {one.name ? `${one.name} — ${one.email}` : one.email}
              </option>
            ))}
          </select>
        </Field>
      ) : null}
      <Field label="Station name">
        <input
          className="input"
          required
          maxLength={60}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Midnight FM"
        />
      </Field>
      {presets.length > 0 ? (
        <Field
          label="Start from a preset"
          hint="A preset fills in the look, starter playlists and open show slots. You can change all of it later."
        >
          <select
            className="input"
            value={presetId}
            onChange={(e) => {
              const id = e.target.value;
              setPresetId(id);
              // Start the AutoDJ switch on the preset's recommendation; it is
              // still the owner's select and can be flipped before creating.
              const picked = presets.find((one) => one.id === id);
              if (picked) setAutodj(picked.autodj ? "yes" : "no");
            }}
          >
            <option value="">Blank station</option>
            {presets.map((one) => (
              <option key={one.id} value={one.id}>
                {one.name}
              </option>
            ))}
          </select>
        </Field>
      ) : null}
      {chosenPreset && chosenPlan ? (
        <div
          className="rounded-lg border border-edge bg-raised p-3 text-xs text-muted"
          aria-live="polite"
        >
          <p className="text-sm font-semibold text-foreground">{chosenPlan.name}</p>
          <p className="mt-1">{chosenPlan.description}</p>
          <p className="mt-2 text-foreground">{presetSummary(chosenPreset)}</p>
          <dl className="mt-2 grid gap-1 sm:grid-cols-[auto_1fr] sm:gap-x-3">
            <dt className="font-semibold">Theme</dt>
            <dd>
              <span
                aria-hidden
                className="mr-1 inline-block h-2.5 w-2.5 rounded-full align-middle"
                style={{ background: chosenPlan.accent }}
              />
              {chosenPlan.themeName}
            </dd>
            <dt className="font-semibold">Genre</dt>
            <dd>{chosenPlan.genre}</dd>
            <dt className="font-semibold">Tagline</dt>
            <dd>{chosenPlan.tagline}</dd>
            <dt className="font-semibold">Playlists</dt>
            <dd>
              {chosenPlan.playlists.length
                ? chosenPlan.playlists.map((one) => one.name).join(" · ")
                : "None"}
            </dd>
            <dt className="font-semibold">Open shows</dt>
            <dd>
              {chosenPlan.shows.length
                ? chosenPlan.shows
                    .slice(0, 4)
                    .map((s) => `${s.dayName} ${s.start}–${s.end} ${s.title}`)
                    .join("; ") +
                  (chosenPlan.shows.length > 4
                    ? `; and ${chosenPlan.shows.length - 4} more`
                    : "")
                : "None"}
            </dd>
          </dl>
        </div>
      ) : null}
      {/* Audio or video, as two announced choices rather than one dropdown with
          a disabled engine picker beside it. Real radios inside their labels, so
          the group is reachable and selectable by keyboard and by a screen
          reader, and the selected card is the one that is bordered. */}
      <fieldset className="space-y-2">
        <legend className="text-xs font-semibold uppercase tracking-wider text-muted">
          Station type
        </legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {STATION_KINDS.map((opt) => (
            <label
              key={opt.value}
              className={`flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 transition-colors ${
                kind === opt.value ? "border-ember bg-raised" : "border-edge"
              }`}
            >
              <input
                type="radio"
                name="station-kind"
                className="mt-0.5 accent-ember"
                value={opt.value}
                checked={kind === opt.value}
                onChange={() => setKind(opt.value)}
              />
              <span>
                <span className="block font-semibold">{opt.label}</span>
                <span className="mt-0.5 block text-xs text-muted">{opt.desc}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      {kind === "audio" ? (
        <section className="space-y-3 rounded-lg border border-edge p-3">
          <h3 className="flex items-center gap-2 text-sm font-bold">
            <HeadingIcon icon="🎧" className="text-sm" />
            Audio
          </h3>
          {!canEditLimits ? (
            <p className="text-xs text-muted">
              Listen slots, bitrate, HD sound and disk allocation are set by a panel
              administrator — ask them if this station needs different limits.
            </p>
          ) : null}
          <div className="grid gap-3 sm:grid-cols-3">
            <Field
              label="Audio engine"
              hint={
                selectedStatus && !selectedStatus.present ? (
                  <span className="text-[#ff8a80]">
                    {engineUnavailableMessage(selectedStatus)}
                  </span>
                ) : (
                  <>
                    {lockedEngine
                      ? "Assigned to your account by the panel administrator. "
                      : null}
                    {ENGINES.find((opt) => opt.value === engine)?.hint ??
                      "Streaming server for this radio"}
                    {selectedStatus?.present ? (
                      <span className="text-[#57d98a]"> Installed on this server.</span>
                    ) : null}
                  </>
                )
              }
            >
              {lockedEngine ? (
                <div
                  className="input flex items-center justify-between gap-2 opacity-80"
                  title="Your host assigned this streaming server to your account"
                >
                  <span>
                    {ENGINES.find((opt) => opt.value === engine)?.label ?? engine}
                  </span>
                  <span className="badge badge-ember !normal-case">assigned</span>
                </div>
              ) : (
                <select className="input" value={engine} onChange={(e) => setEngine(e.target.value)}>
                  {ENGINES.map((opt) => {
                    const status = statusById.get(opt.value);
                    return (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                        {status ? ` — ${engineStatusShort(status)}` : ""}
                      </option>
                    );
                  })}
                </select>
              )}
            </Field>
            <Field label="Mount point" hint={dnas ? "Shoutcast uses /" : undefined}>
              <input
                className="input"
                value={dnas ? "/" : mount}
                onChange={(e) => setMount(e.target.value)}
                disabled={dnas}
              />
            </Field>
            <Field
              label="HD sound"
              hint={canEditLimits ? HD_HINT : "Set by a panel administrator"}
            >
              <select
                className="input disabled:cursor-not-allowed disabled:opacity-60"
                value={hd}
                disabled={!canEditLimits}
                onChange={(e) => setHd(e.target.value)}
              >
                <option value="no">No</option>
                <option value="yes">Yes — {HD_BITRATE} kbps</option>
              </select>
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Field
              label="Listen slots"
              hint={
                canEditLimits ? "Max listeners at once" : "Set by a panel administrator"
              }
            >
              <select
                className="input disabled:cursor-not-allowed disabled:opacity-60"
                value={listenSlots}
                disabled={!canEditLimits}
                onChange={(e) => setListenSlots(e.target.value)}
              >
                {LISTEN_SLOT_CHOICES.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </Field>
            <Field
              label="Disk allocation"
              hint={
                canEditLimits ? "For this station's media library" : "Set by a panel administrator"
              }
            >
              <select
                className="input disabled:cursor-not-allowed disabled:opacity-60"
                value={disk}
                disabled={!canEditLimits}
                onChange={(e) => setDisk(e.target.value)}
              >
                <option value={DISK_ALLOCATION_DEFAULT}>Server default</option>
                {DISK_CHOICES_MB.map((mb) => (
                  <option key={mb} value={mb}>
                    {formatDiskMb(mb)}
                  </option>
                ))}
              </select>
            </Field>
            <Field
              label="Bitrate"
              hint={
                !canEditLimits
                  ? "Set by a panel administrator"
                  : hdOn
                    ? `Pinned by HD sound (${HD_BITRATE} kbps)`
                    : "AutoDJ encode quality"
              }
            >
              <select
                className="input disabled:cursor-not-allowed disabled:opacity-60"
                value={hdOn ? String(HD_BITRATE) : bitrate}
                onChange={(e) => setBitrate(e.target.value)}
                disabled={hdOn || !canEditLimits}
              >
                {BITRATE_CHOICES.map((b) => (
                  <option key={b} value={b}>
                    {b} kbps
                  </option>
                ))}
              </select>
            </Field>
            <Field label="AutoDJ" hint="Play the library automatically">
              <select className="input" value={autodj} onChange={(e) => setAutodj(e.target.value)}>
                <option value="no">No</option>
                <option value="yes">Yes</option>
              </select>
            </Field>
          </div>
        </section>
      ) : (
        <section className="space-y-3 rounded-lg border border-edge p-3">
          <h3 className="flex items-center gap-2 text-sm font-bold">
            <HeadingIcon icon="🎥" className="text-sm" />
            Live video
          </h3>
          {/* Every ingest does the same job (RTMP in, HLS out) on its own RTMP
              port; the choice belongs to the station, like a radio's engine.
              The mount, the encode and the AutoDJ belong to a radio and are
              absent here instead of greyed out. */}
          <Field
            label="Video engine"
            hint={
              selectedVideoStatus && !selectedVideoStatus.present ? (
                <span className="text-[#ff8a80]">
                  {engineUnavailableMessage(selectedVideoStatus)}
                </span>
              ) : (
                <>
                  {VIDEO_ENGINE_CHOICES.find((opt) => opt.value === videoEngine)?.hint ??
                    "RTMP ingest that writes the HLS the panel serves"}
                  {selectedVideoStatus?.present ? (
                    <span className="text-[#57d98a]"> Installed on this server.</span>
                  ) : null}
                </>
              )
            }
          >
            <select
              className="input"
              value={videoEngine}
              onChange={(e) => setVideoEngine(e.target.value)}
            >
              {VIDEO_ENGINE_CHOICES.map((opt) => {
                const status = videoStatusById.get(opt.value);
                return (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                    {status ? ` — ${engineStatusShort(status)}` : ""}
                  </option>
                );
              })}
            </select>
          </Field>
          <p className="text-xs text-muted">
            Publish with OBS to this server&apos;s RTMP port using the station&apos;s stream key — both
            are shown on the station&apos;s Video tab as soon as it exists. Viewers watch the HLS
            stream the panel serves, and the viewer count is the ingest&apos;s connected readers.
            Red5 Free is open source and installed by the one-liner (RTMP bridged to HLS with ffmpeg);
            Red5 Pro is a licensed server and must already be installed on this host.
          </p>
        </section>
      )}
      <button className="btn btn-primary w-full" disabled={busy}>
        {busy ? "Allocating…" : "Create station"}
      </button>
    </form>
  );
}

type NowPlaying = {
  title: string | null;
  listeners: number | null;
  online: boolean;
  /** False when the engine is up but nothing is publishing to the mount. */
  sourceConnected?: boolean | null;
};

type LiveStatus = {
  status: string;
  engineRunning: boolean;
  autodjRunning: boolean;
  autodjEnabled: boolean;
  listeners: number;
  peak: number;
  lastError: string | null;
  nowPlaying?: NowPlaying;
};

export function StationActions({
  stationId,
  status,
  autodj,
  detailed = false,
}: {
  stationId: string;
  status: string;
  autodj: boolean;
  detailed?: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [live, setLive] = useState<LiveStatus | null>(null);

  async function call(path: string, body?: unknown, key?: string) {
    setBusy(key ?? path);
    setMsg(null);
    try {
      const res = await fetch(path, {
        method: "POST",
        headers: body ? { "Content-Type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = await res.json();
      if (!res.ok) {
        setMsg({ kind: "error", text: data.error || "Action failed." });
      } else if (data.warning) {
        setMsg({ kind: "error", text: data.warning });
      } else {
        setMsg({ kind: "ok", text: data.message || "Done." });
      }
    } catch {
      setMsg({ kind: "error", text: "Network error." });
    }
    setBusy(null);
    router.refresh();
  }

  // live status polling
  useEffect(() => {
    let alive = true;
    async function poll() {
      try {
        const res = await fetch(`/api/stations/${stationId}/status`);
        if (!res.ok) return;
        const data = (await res.json()) as LiveStatus;
        if (alive) setLive(data);
      } catch {
        /* ignore */
      }
    }
    poll();
    const t = setInterval(poll, 5000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [stationId]);

  const running = (live?.engineRunning ?? status === "running");
  const djEnabled = live?.autodjEnabled ?? autodj;
  const djRunning = live?.autodjRunning ?? false;

  return (
    <div className="space-y-3">
      {/* On-air metadata — the same title the public player and VLC see. */}
      <NowPlayingBadge np={live?.nowPlaying ?? null} fallbackStatus={status} />

      <div className="flex flex-wrap gap-2">
        {running ? (
          <button
            className="btn btn-danger !py-1.5 !text-sm"
            disabled={busy !== null}
            onClick={() => call(`/api/stations/${stationId}/stop`)}
          >
            {busy?.endsWith("/stop") ? "Stopping…" : "Stop stream"}
          </button>
        ) : (
          <button
            className="btn btn-primary !py-1.5 !text-sm"
            disabled={busy !== null}
            onClick={() => call(`/api/stations/${stationId}/start`)}
          >
            {busy?.endsWith("/start") ? "Starting…" : "Start stream"}
          </button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span
          className={`badge ${
            djRunning ? "badge-ok" : djEnabled ? "badge-ember" : "badge-stopped"
          }`}
        >
          {djRunning ? "AutoDJ: running" : djEnabled ? "AutoDJ: armed" : "AutoDJ: off"}
        </span>
        <button
          className="btn btn-ghost !py-1.5 !text-sm"
          disabled={busy !== null || djRunning}
          title="Start the AutoDJ (Liquidsoap) process"
          onClick={() =>
            call(`/api/stations/${stationId}/autodj`, { action: "start" }, "autodj:start")
          }
        >
          {busy === "autodj:start" ? "Starting…" : "Start AutoDJ"}
        </button>
        <button
          className="btn btn-ghost !py-1.5 !text-sm"
          disabled={busy !== null || (!djRunning && !djEnabled)}
          title="Stop AutoDJ and disarm it"
          onClick={() =>
            call(`/api/stations/${stationId}/autodj`, { action: "stop" }, "autodj:stop")
          }
        >
          {busy === "autodj:stop" ? "Stopping…" : "Stop AutoDJ"}
        </button>
        <button
          className="btn btn-ghost !py-1.5 !text-sm"
          disabled={busy !== null || !djRunning}
          title="Restart the AutoDJ process"
          onClick={() =>
            call(`/api/stations/${stationId}/autodj`, { action: "restart" }, "autodj:restart")
          }
        >
          {busy === "autodj:restart" ? "Restarting…" : "Restart AutoDJ"}
        </button>
      </div>

      {detailed ? (
        <div className="grid grid-cols-3 gap-2 text-center">
          <div className="rounded-lg bg-raised p-3">
            <div className="text-lg font-bold">
              {live?.listeners ?? 0}
            </div>
            <div className="text-[11px] uppercase tracking-wide text-muted">listeners</div>
          </div>
          <div className="rounded-lg bg-raised p-3">
            <div className="text-lg font-bold">{live?.peak ?? 0}</div>
            <div className="text-[11px] uppercase tracking-wide text-muted">peak</div>
          </div>
          <div className="rounded-lg bg-raised p-3">
            <div className={`text-lg font-bold ${live?.autodjRunning ? "text-ok" : ""}`}>
              {live?.autodjRunning ? "ON" : "OFF"}
            </div>
            <div className="text-[11px] uppercase tracking-wide text-muted">autodj proc</div>
          </div>
        </div>
      ) : null}

      {msg ? <Alert kind={msg.kind}>{msg.text}</Alert> : null}
      {detailed && live?.lastError ? (
        <pre className="max-h-32 overflow-auto rounded bg-raised p-2 text-[11px] text-[#ff8a80]">
          {live.lastError}
        </pre>
      ) : null}
    </div>
  );
}

/**
 * On-air metadata in the broadcast controls: the current track as the engine
 * reports it (Icecast status-json / Shoutcast stats, with the in-stream ICY
 * fallback). Purely presentational — the parent's 5s status poll supplies the
 * value, so there is no second polling loop or duplicated state here.
 */
export function NowPlayingBadge({
  np,
  fallbackStatus = "stopped",
}: {
  /** Latest now-playing data from the parent's status poll; null until one arrives. */
  np: NowPlaying | null;
  /** Used before any poll succeeds and metadata is unknown. */
  fallbackStatus?: string;
}) {
  // No poll has answered yet, or the last one failed: nothing at all is known
  // about the engine. The badge used to answer with the engine's verdict even
  // then, so the first paint of every page load claimed "nothing reported by
  // the engine" about an engine nobody had asked yet — seconds of it, since the
  // status route probes the stats endpoint, the stream's ICY block and the
  // played file before it can answer. Say what is actually true instead.
  const pending = np === null;
  const view = np ?? {
    title: null,
    listeners: null,
    online: fallbackStatus === "running",
    sourceConnected: null,
  };
  // An engine that is up with nothing connected to it is silence, not a station
  // on air with a missing title: say which one it is, because they need
  // different fixes (start the AutoDJ or connect a DJ, versus look at a source
  // that publishes no track). `sourceConnected === null` means unknown, and then
  // the engine's answer stands.
  const silent = view.online && view.sourceConnected === false;
  const onAir = view.online && !silent;

  return (
    <div className="rounded-lg bg-raised px-3.5 py-2.5">
      <div className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-wider text-muted">
        <span
          className={`onair-dot ${onAir ? "" : "opacity-40"}`}
          style={{ background: onAir ? "var(--color-ember)" : "var(--color-muted)" }}
        />
        {onAir ? "On air" : "Off air"}
      </div>
      <div className="mt-1 truncate font-semibold" title={view.title ?? undefined}>
        {view.title ||
          (pending
            ? "Checking the engine…"
            : silent
              ? "Silent — nothing is connected. Start the AutoDJ or connect your DJ software"
              : view.online
                ? "Metadata unavailable — nothing reported by the engine"
                : "Nothing playing — start the stream")}
      </div>
      {view.title ? (
        <div className="mt-0.5 text-[11px] text-muted">
          {view.listeners != null ? `${view.listeners} listening · ` : ""}live from the stream
        </div>
      ) : null}
    </div>
  );
}
