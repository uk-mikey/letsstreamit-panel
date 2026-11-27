"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert, Field } from "@/components/ui";
import { BITRATE_CHOICES, DISK_ALLOCATION_DEFAULT } from "@/components/station-controls";
import { DISK_CHOICES_MB, formatDiskMb, HD_BITRATE, HD_HINT } from "@/lib/station-limits";
// From the pure engine module, not from `@/lib/streams`: this is a client
// component, and the family question must not drag `node:fs` into the bundle.
import { isIcecastFamily } from "@/lib/engines";

export function StationSettingsForm({
  stationId,
  initial,
  engine,
  kind,
  canEditLimits,
}: {
  stationId: string;
  initial: {
    name: string;
    maxListeners: number;
    mount: string;
    bitrate: number;
    /** HD sound pins the encode to 320 kbps / 48 kHz stereo. */
    hdAudio: boolean;
    /** This station's own media allocation in MB; null = the server default. */
    diskQuotaMb: number | null;
    crossfade: number;
    normalize: boolean;
    noRepeatMinutes: number;
    subscriberOnly: boolean;
    ladder: string;
    recordShows: boolean;
  };
  engine: string;
  /** 'audio' | 'video' — which of the two this station is. */
  kind: string;
  /**
   * Site administrators only: the listener cap, bitrate, HD sound and disk
   * allocation are engine/plan limits, so an owner can read them but not
   * change them (the API refuses the same fields for the same reason).
   */
  canEditLimits: boolean;
}) {
  const router = useRouter();
  // A video station has no AutoDJ encode, no mount point and no bitrate ladder:
  // its audio track is whatever OBS publishes, so those fields would be knobs
  // that do nothing.
  const audio = kind !== "video";
  const [name, setName] = useState(initial.name);
  const [maxListeners, setMaxListeners] = useState(String(initial.maxListeners));
  const [bitrate, setBitrate] = useState(String(initial.bitrate));
  const [mount, setMount] = useState(initial.mount);
  // HD sound (a pinned 320 kbps encode) and the station's own disk allocation.
  // The select shows "Server default" when the column is NULL, which is exactly
  // what the server does with it.
  const [hd, setHd] = useState(initial.hdAudio);
  const [disk, setDisk] = useState(
    initial.diskQuotaMb === null ? DISK_ALLOCATION_DEFAULT : String(initial.diskQuotaMb)
  );
  // Playback polish (F12): crossfade, loudness normalisation, no-repeat window.
  const [crossfade, setCrossfade] = useState(String(initial.crossfade));
  const [normalize, setNormalize] = useState(initial.normalize);
  const [noRepeat, setNoRepeat] = useState(String(initial.noRepeatMinutes));
  // Bitrate ladder (F13) and subscriber-only gating (F16).
  const [ladder, setLadder] = useState(initial.ladder);
  const [subscriberOnly, setSubscriberOnly] = useState(initial.subscriberOnly);
  // Recording (feature 3).
  const [recordShows, setRecordShows] = useState(initial.recordShows);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState(false);
  const [busy, setBusy] = useState(false);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setOk(false);
    try {
      const payload: Record<string, unknown> = {
        name,
        ...(isIcecastFamily(engine) ? { mount } : {}),
        crossfade: Number(crossfade),
        normalize,
        noRepeatMinutes: Number(noRepeat),
        subscriberOnly,
        ladder,
        recordShows,
      };
      // Sent only by an administrator: an owner's save leaves the four limits
      // exactly as they are, rather than echoing back the values it was shown.
      if (canEditLimits) {
        payload.maxListeners = Number(maxListeners);
        // HD decides the encode, so the value sent is the one the station will
        // actually stream — the two are never contradictory (the API refuses
        // that combination anyway).
        payload.bitrate = hd ? HD_BITRATE : Number(bitrate);
        payload.hdAudio = hd;
        payload.diskQuotaMb = disk === DISK_ALLOCATION_DEFAULT ? null : Number(disk);
      }
      const res = await fetch(`/api/stations/${stationId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) setError(data.error || "Save failed.");
      else setOk(true);
    } catch {
      setError("Network error.");
    }
    setBusy(false);
    router.refresh();
  }

  return (
    <form onSubmit={save} className="space-y-4">
      {error ? <Alert>{error}</Alert> : null}
      {ok ? <Alert kind="ok">Settings saved.</Alert> : null}
      {!canEditLimits ? (
        <p className="text-sm text-muted">
          Max listeners, bitrate, HD sound and disk allocation are set by a panel
          administrator. You can rename the station and adjust playback below.
        </p>
      ) : null}
      <Field label="Station name">
        <input
          className="input"
          value={name}
          maxLength={60}
          required
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
      <Field
        label="Max listeners"
        hint={canEditLimits ? undefined : "Set by a panel administrator"}
      >
        <input
          className="input disabled:cursor-not-allowed disabled:opacity-60"
          type="number"
          min={1}
          max={10000}
          value={maxListeners}
          disabled={!canEditLimits}
          onChange={(e) => setMaxListeners(e.target.value)}
        />
      </Field>
      {audio ? (
        <Field
          label="Bitrate"
          hint={
            !canEditLimits
              ? "Set by a panel administrator"
              : hd
                ? `Pinned by HD sound (${HD_BITRATE} kbps) — turn HD off to choose another`
                : "AutoDJ encode quality — applied when AutoDJ next starts"
          }
        >
          <select
            className="input disabled:cursor-not-allowed disabled:opacity-60"
            value={hd ? String(HD_BITRATE) : bitrate}
            onChange={(e) => setBitrate(e.target.value)}
            disabled={hd || !canEditLimits}
          >
            {/* Keep a stored value outside the presets visible instead of silently showing another one */}
            {!BITRATE_CHOICES.includes(Number(bitrate)) ? (
              <option value={bitrate}>{bitrate} kbps</option>
            ) : null}
            {BITRATE_CHOICES.map((b) => (
              <option key={b} value={b}>
                {b} kbps
              </option>
            ))}
          </select>
        </Field>
      ) : null}
      {audio ? (
        <Field
          label="HD sound"
          hint={canEditLimits ? HD_HINT : "Set by a panel administrator"}
        >
          <select
            className="input disabled:cursor-not-allowed disabled:opacity-60"
            value={hd ? "yes" : "no"}
            disabled={!canEditLimits}
            onChange={(e) => setHd(e.target.value === "yes")}
          >
            <option value="no">No</option>
            <option value="yes">Yes — {HD_BITRATE} kbps</option>
          </select>
        </Field>
      ) : null}
      <Field
        label="Disk allocation"
        hint={
          canEditLimits
            ? "What this station's media library (and listener mixes) may use. Server default follows Admin → Server settings"
            : "Set by a panel administrator"
        }
      >
        <select
          className="input disabled:cursor-not-allowed disabled:opacity-60"
          value={disk}
          disabled={!canEditLimits}
          onChange={(e) => setDisk(e.target.value)}
        >
          <option value={DISK_ALLOCATION_DEFAULT}>Server default</option>
          {/* A stored allocation outside the presets stays visible rather than
              being silently replaced by a neighbour. */}
          {disk !== DISK_ALLOCATION_DEFAULT &&
          !(DISK_CHOICES_MB as readonly number[]).includes(Number(disk)) ? (
            <option value={disk}>{formatDiskMb(Number(disk))}</option>
          ) : null}
          {DISK_CHOICES_MB.map((mb) => (
            <option key={mb} value={mb}>
              {formatDiskMb(mb)}
            </option>
          ))}
        </select>
      </Field>
      {isIcecastFamily(engine) ? (
        <Field label="Mount point" hint="Must start with /. Engine restart applies it.">
          <input className="input" value={mount} onChange={(e) => setMount(e.target.value)} />
        </Field>
      ) : null}
      <Field label="Crossfade (seconds)" hint="0 = hard cuts, up to 12s blends between tracks">
        <input
          className="input"
          type="number"
          min={0}
          max={12}
          value={crossfade}
          onChange={(e) => setCrossfade(e.target.value)}
        />
      </Field>
      <label className="flex items-center gap-2 text-sm font-semibold">
        <input
          type="checkbox"
          checked={normalize}
          onChange={(e) => setNormalize(e.target.checked)}
        />
        Normalise loudness (even out quiet/loud tracks)
      </label>
      <Field label="No-repeat window (minutes)" hint="A track won't repeat within this window. 0 = off">
        <input
          className="input"
          type="number"
          min={0}
          max={1440}
          value={noRepeat}
          onChange={(e) => setNoRepeat(e.target.value)}
        />
      </Field>
      {isIcecastFamily(engine) ? (
        <Field
          label="Bitrate ladder"
          hint="Extra lower-bitrate mounts for slow connections, e.g. 64,96. Empty = off"
        >
          <input
            className="input"
            value={ladder}
            placeholder="64,96"
            onChange={(e) => setLadder(e.target.value)}
          />
        </Field>
      ) : null}
      <label className="flex items-center gap-2 text-sm font-semibold">
        <input
          type="checkbox"
          checked={subscriberOnly}
          onChange={(e) => setSubscriberOnly(e.target.checked)}
        />
        Subscriber-only stream (listeners must be signed in)
      </label>
      <label className="flex items-center gap-2 text-sm font-semibold">
        <input
          type="checkbox"
          checked={recordShows}
          onChange={(e) => setRecordShows(e.target.checked)}
        />
        Record every broadcast to the episode archive
      </label>
      <button className="btn btn-primary" disabled={busy}>
        {busy ? "Saving…" : "Save settings"}
      </button>
    </form>
  );
}

export function DeleteStationButton({ stationId, name }: { stationId: string; name: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  return (
    <button
      className="btn btn-danger !py-1.5 !text-sm"
      disabled={busy}
      onClick={async () => {
        if (!confirm(`Delete station "${name}"? This removes its media and configs permanently.`))
          return;
        setBusy(true);
        try {
          const res = await fetch(`/api/stations/${stationId}`, { method: "DELETE" });
          if (res.ok) {
            router.push("/dashboard");
            router.refresh();
          }
        } finally {
          setBusy(false);
        }
      }}
    >
      {busy ? "Deleting…" : "Delete station"}
    </button>
  );
}
