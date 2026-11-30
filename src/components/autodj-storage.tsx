/**
 * AutoDJ storage — how much of its allocation a station's music library
 * occupies, and how much room the **server's** volume has left for it.
 *
 * A station owner has two different limits and they fail differently: the
 * library allocation is theirs (raised on the station's Settings tab, or the
 * server-wide fallback), while the volume is shared with every other station,
 * the engine logs and the recordings. Both are shown together here, on the
 * station's own Overview tab, because "my upload was refused" has two possible
 * answers and the panel should name the right one without making anyone read a
 * raw error.
 *
 * The numbers are computed by the page with exactly the functions the upload
 * route enforces (`mediaBudget()` in src/lib/media-guard.ts and `diskUsage()` in
 * src/lib/server-info.ts), so this card cannot promise room an upload would be
 * refused — and every threshold, percentage and byte count comes from
 * `src/lib/server-load.ts`, the same pure module the admin's Server card uses.
 */

import {
  buildDisk,
  diskBand,
  diskTone,
  formatBytes,
  percent,
  usageTone,
  type DiskBand,
  type DiskUsageLike,
} from "@/lib/server-load";
import { Meter, toneBadge, type Tone } from "@/components/usage";
import { HeadingIcon } from "@/components/heading-icon";

/** What the library's own state reads as, in the badge. */
const LIBRARY_LABEL: Record<Tone, string> = {
  ok: "Room to spare",
  busy: "Getting full",
  critical: "Library full",
};

/** What the shared volume's state reads as, when it needs saying at all. */
const VOLUME_LABEL: Record<DiskBand, string> = {
  ok: "",
  low: "Server disk filling up",
  critical: "Server disk almost full",
};

export function AutoDjStorage({
  tracks,
  usedBytes,
  quotaBytes,
  fileLimitBytes,
  disk,
  ownQuota,
}: {
  /** Tracks in the library — what a track count actually means to a DJ. */
  tracks: number;
  usedBytes: number;
  /** This station's allocation, or the server-wide one when it has none. */
  quotaBytes: number;
  /** The per-file cap the upload guard applies (100 MB). */
  fileLimitBytes: number;
  /** The volume holding the media directory, or null when unreadable. */
  disk: DiskUsageLike | null;
  /** True when the allocation is this station's own, not the server default. */
  ownQuota: boolean;
}) {
  const libraryPercent = percent(usedBytes, quotaBytes);
  const libraryTone = usageTone(libraryPercent);
  const volume = buildDisk(disk);
  const volumeBand = diskBand(volume);
  // The one place an operator is told where to go: their own station's Settings
  // tab raises an allocation of their own, and only an admin can move the
  // server-wide number.
  const where = ownQuota ? "this station's Settings tab (Disk allocation)" : "Admin → Server settings";

  return (
    <section className="card p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-bold">
            <HeadingIcon icon="💾" />
            AutoDJ storage
          </h2>
          <p className="mt-1 text-sm text-muted">
            Where your music lives, how much of this station&apos;s allocation it uses, and what is
            left on the server for it.
          </p>
        </div>
        <span className={`badge ${toneBadge(libraryTone)}`}>{LIBRARY_LABEL[libraryTone]}</span>
      </div>

      <div className="mt-5 grid gap-5 lg:grid-cols-2">
        <Meter
          label="Music library"
          usedBytes={usedBytes}
          totalBytes={quotaBytes}
          percent={libraryPercent}
          tone={libraryTone}
          format={formatBytes}
          note={`${tracks} ${tracks === 1 ? "track" : "tracks"} · up to ${formatBytes(fileLimitBytes)} per file · ${
            ownQuota ? "this station's own allocation" : "the server-wide allocation"
          }`}
        />

        {volume ? (
          <Meter
            label="Server disk"
            usedBytes={volume.usedBytes}
            totalBytes={volume.totalBytes}
            percent={volume.usedPercent}
            tone={diskTone(volumeBand)}
            format={formatBytes}
            note={`${formatBytes(volume.freeBytes)} free on the volume that holds every station's media and engine logs.`}
          />
        ) : (
          <p className="text-xs leading-relaxed text-muted">
            The size of the server&apos;s volume could not be read on this host — the library
            allocation above is still the limit an upload is checked against.
          </p>
        )}
      </div>

      {libraryTone === "critical" ? (
        <p className="mt-4 rounded-lg border border-flame/40 bg-flame/10 px-3 py-2 text-xs leading-relaxed text-[#ff8a80]">
          This library is full: new uploads are refused, and AutoDJ keeps playing the tracks already
          here. Delete some, or raise the allocation in {where}.
        </p>
      ) : null}

      {volumeBand !== "ok" ? (
        <p className="mt-3 rounded-lg border border-ember/40 bg-ember/10 px-3 py-2 text-xs leading-relaxed text-ember-soft">
          {VOLUME_LABEL[volumeBand]} — {formatBytes(volume?.freeBytes ?? 0)} left. This volume is
          shared by every station on the host, and uploads are refused before it is full so the
          engines still have room for their logs. Clear space on the server, or ask an admin to.
        </p>
      ) : null}

      {libraryTone !== "critical" && volumeBand === "ok" ? (
        <p className="mt-4 text-xs leading-relaxed text-muted">
          AutoDJ plays straight from this folder — deleting a track frees its space immediately, and
          no re-encode is needed when you add one.
        </p>
      ) : null}
    </section>
  );
}
