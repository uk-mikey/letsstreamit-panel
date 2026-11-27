/**
 * The numbers a station is created and edited against.
 *
 * Pure and free of `node:` imports on purpose: the create form and the settings
 * tab are client components, while the encoder (src/lib/streams.ts), the upload
 * guard (src/lib/media-guard.ts) and station creation (src/lib/stations.ts) are
 * server-side. Keeping the option list and the value the server accepts in one
 * place is what stops a form offering an allocation the guard would clamp, or an
 * "HD" choice that means something different to the encoder.
 */

/** HD sound: what the option actually pins the AutoDJ encode to. */
export const HD_BITRATE = 320;
export const HD_SAMPLE_RATE = 48000;
/** What the HD chip and the form hint say, so both read the same. */
export const HD_LABEL = `${HD_BITRATE} kbps · ${HD_SAMPLE_RATE / 1000} kHz stereo`;

/** One line on what HD buys, shown beside the option. */
export const HD_HINT = "Pins the AutoDJ encode to 320 kbps at 48 kHz stereo";

/**
 * Disk allocations the create form and the settings tab offer (MB). 1 GB holds
 * roughly 16 hours of 128 kbps MP3, so the list starts where a real library
 * starts and stops at 50 GB — past that an operator should be typing a number
 * into the server-wide setting, not allocating it to one radio.
 */
export const DISK_CHOICES_MB = [1024, 2048, 5120, 10240, 25600, 51200] as const;

/** The band an allocation may sit in — the same one the server-wide quota uses. */
export const MIN_DISK_MB = 64;
export const MAX_DISK_MB = 1024 * 1024; // 1 TB
/** Server-wide default when the admin setting and MEDIA_QUOTA_MB are both unset. */
export const DEFAULT_DISK_MB = 5120; // 5 GB, ~80 hours of 128 kbps MP3

/** A disk allocation as an operator reads it: "5 GB", "512 MB", "1 TB". */
export function formatDiskMb(mb: number): string {
  if (mb >= 1024 * 1024) return `${(mb / (1024 * 1024)).toFixed(mb % (1024 * 1024) === 0 ? 0 : 1)} TB`;
  if (mb >= 1024) return `${(mb / 1024).toFixed(mb % 1024 === 0 ? 0 : 1)} GB`;
  return `${Math.round(mb)} MB`;
}

/**
 * A per-station allocation from untrusted input.
 *
 * `null` is a real answer — "the server default" — and is what an empty field,
 * a missing key, `0` or a non-numeric value all mean. Anything else is clamped
 * into the band rather than refused, which is how the server-wide quota has
 * always behaved (`clampQuotaMb`): the panel never bricks a station over a
 * number, it just stores the nearest legal one.
 */
export function parseDiskQuotaMb(value: unknown): number | null {
  if (value === null || value === undefined || value === "" || value === "default") return null;
  const mb = Math.floor(Number(value));
  if (!Number.isFinite(mb) || mb <= 0) return null;
  return Math.min(Math.max(mb, MIN_DISK_MB), MAX_DISK_MB);
}
