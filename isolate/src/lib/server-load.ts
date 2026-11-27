/**
 * Server load and storage — the vocabulary, the arithmetic and the wording that
 * both **Admin → System overview** and a station's **AutoDJ storage** panel
 * read.
 *
 * Pure on purpose, and free of `node:` imports: the numbers themselves come from
 * `src/lib/server-info.ts` (which needs `node:os` and `fs`) and from
 * `mediaBudget()` in `src/lib/media-guard.ts`, while the panels that draw them
 * are client components and may only import what the browser can evaluate.
 *
 * Everything here is a total function of its arguments — no globals, no clock,
 * no filesystem — so the thresholds, the clamping, the rounding and the
 * formatting are checked rather than trusted (scripts/verify-server-info.ts).
 * What an operator is told ("Busy", "92% used") is therefore a decision of this
 * file alone, not of whichever route happened to answer.
 */

/** How the machine is coping, from its one-minute load per core. */
export type LoadBand = "idle" | "steady" | "busy" | "overloaded";

/** How full a volume is: fine, worth watching, or about to refuse writes. */
export type DiskBand = "ok" | "low" | "critical";

export type ServerMemory = {
  totalBytes: number;
  /** `total - free`, i.e. what the OS is not holding free right now. */
  usedBytes: number;
  freeBytes: number;
  usedPercent: number;
};

export type ServerDisk = {
  totalBytes: number;
  /**
   * What is on the volume (the same figure `df` prints as *Used*). Note that
   * `used + free` may be **less** than `total`: a filesystem keeps a slice
   * reserved for root (`df` shows it as the gap between Avail and the total),
   * and that slice is neither "used" nor promised to a writer.
   */
  usedBytes: number;
  /** Space an ordinary writer may still use (`statfs` `bavail`). */
  freeBytes: number;
  usedPercent: number;
};

/** A volume as a caller measures it: bytes on disk, and what may be written. */
export type DiskUsageLike = {
  totalBytes: number;
  freeBytes: number;
  /** What is already on it; derived from `total - free` when not supplied. */
  usedBytes?: number;
};

export type ServerLoad = {
  /** Logical CPUs; at least 1, so a percentage always has a denominator. */
  cpuCount: number;
  load1: number;
  load5: number;
  load15: number;
  /** The one-minute load as a percentage of **one core** per runnable task. */
  loadPercent: number;
  band: LoadBand;
  memory: ServerMemory;
  /** Null when the platform will not report the volume's size. */
  disk: ServerDisk | null;
};

/** A percentage, 0–100, to one decimal — never NaN, negative or over 100. */
export function percent(part: number, total: number): number {
  if (!Number.isFinite(part) || !Number.isFinite(total) || total <= 0) return 0;
  return Math.round(Math.min(100, Math.max(0, (part / total) * 100)) * 10) / 10;
}

/**
 * The one-minute load average, read per core.
 *
 * A load of `n` means `n` runnable tasks; on a four-core box a load of 4 is
 * "every core busy", which is 100%. Normalising this way is the only way the
 * number means the same thing on a 2-core VPS and a 64-core host, and it is
 * what the badge says rather than a bare decimal nobody can judge.
 */
export function loadPercent(load1: number, cpuCount: number): number {
  const cores = Number.isFinite(cpuCount) && cpuCount >= 1 ? cpuCount : 1;
  const load = Number.isFinite(load1) && load1 > 0 ? load1 : 0;
  return Math.round(Math.min(100, Math.max(0, (load / cores) * 100)) * 10) / 10;
}

/**
 * Where a load percentage lands. The thresholds are deliberately generous:
 * a station's encode at 100% (every core has one task) is normal for a moment,
 * and an operator should not be alarmed by it. Past 100% the machine is
 * queuing work, and that is the state worth a red badge.
 */
export function loadBand(load: number): LoadBand {
  if (!Number.isFinite(load) || load < 10) return "idle";
  if (load < 60) return "steady";
  if (load < 100) return "busy";
  return "overloaded";
}

export function loadBandLabel(band: LoadBand): string {
  switch (band) {
    case "idle":
      return "Idle";
    case "steady":
      return "Steady";
    case "busy":
      return "Busy";
    case "overloaded":
      return "Overloaded";
  }
}

/** Free space below this is reported as critical: an upload may be refused. */
export const CRITICAL_FREE_BYTES = 512 * 1024 * 1024;
/** Used percentages at which a volume is "worth watching" and "nearly full". */
export const LOW_USED_PERCENT = 80;
export const CRITICAL_USED_PERCENT = 92;

/**
 * How a volume reads.
 *
 * Free space is checked first and separately from the percentage: a small
 * volume that is only 60% full can still have nothing left to write into —
 * the upload guard keeps a floor of free space (`MIN_FREE_BYTES` in
 * src/lib/media-guard.ts), so what matters is the bytes that remain, not the
 * proportion. A volume the platform will not report is "ok" rather than
 * alarming: refusing to invent a warning is part of being trustworthy.
 */
export function diskBand(disk: Pick<ServerDisk, "totalBytes" | "freeBytes"> | null): DiskBand {
  if (!disk || !Number.isFinite(disk.totalBytes) || disk.totalBytes <= 0) return "ok";
  if (Number.isFinite(disk.freeBytes) && disk.freeBytes <= CRITICAL_FREE_BYTES) return "critical";
  const used = percent(disk.totalBytes - disk.freeBytes, disk.totalBytes);
  if (used >= CRITICAL_USED_PERCENT) return "critical";
  if (used >= LOW_USED_PERCENT) return "low";
  return "ok";
}

/** The colour a usage percentage deserves, for a meter fill. */
export function usageTone(usedPercent: number): "ok" | "busy" | "critical" {
  if (!Number.isFinite(usedPercent) || usedPercent < LOW_USED_PERCENT) return "ok";
  if (usedPercent < CRITICAL_USED_PERCENT) return "busy";
  return "critical";
}

/** The colour a volume's band deserves, for a badge or a meter. */
export function diskTone(band: DiskBand): "ok" | "busy" | "critical" {
  if (band === "critical") return "critical";
  if (band === "low") return "busy";
  return "ok";
}

/** The colour a load band deserves, for a badge or a meter. */
export function loadTone(band: LoadBand): "ok" | "busy" | "critical" {
  if (band === "overloaded") return "critical";
  if (band === "busy") return "busy";
  return "ok";
}

/**
 * Bytes as an operator reads them. Binary units (1024), because that is what
 * `df`, the kernel and this panel's own quotas use — a "TB" here is the same
 * terabyte the disk allocation form means.
 */
export function formatBytes(bytes: number): string {
  const value = Number.isFinite(bytes) ? Math.max(0, bytes) : 0;
  if (value >= 1024 ** 4) return `${(value / 1024 ** 4).toFixed(2)} TB`;
  if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(2)} GB`;
  if (value >= 1024 ** 2) return `${(value / 1024 ** 2).toFixed(1)} MB`;
  if (value >= 1024) return `${Math.round(value / 1024)} KB`;
  return `${Math.round(value)} B`;
}

/**
 * Uptime in the two units that matter, e.g. `12d 4h`, `3h 12m`, `42m`, `18s`.
 * Never zero-length: a panel that just came up reads `0s`, not "".
 */
export function formatUptime(seconds: number): string {
  const total = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

/** The three load averages as one line: `0.42 · 0.51 · 0.60`. */
export function formatLoad(load: Pick<ServerLoad, "load1" | "load5" | "load15">): string {
  const at = (value: number) => (Number.isFinite(value) && value > 0 ? value : 0).toFixed(2);
  return `${at(load.load1)} · ${at(load.load5)} · ${at(load.load15)}`;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** A volume as the panels read it, or null when it could not be measured. */
export function buildDisk(raw: DiskUsageLike | null | undefined): ServerDisk | null {
  if (!raw) return null;
  const totalBytes = Math.max(0, Math.round(Number(raw.totalBytes) || 0));
  if (totalBytes <= 0) return null;
  const freeBytes = clamp(Math.round(Number(raw.freeBytes) || 0), 0, totalBytes);
  const usedBytes = Number.isFinite(raw.usedBytes)
    ? clamp(Math.round(raw.usedBytes as number), 0, totalBytes)
    : totalBytes - freeBytes;
  return { totalBytes, usedBytes, freeBytes, usedPercent: percent(usedBytes, totalBytes) };
}

export type LoadInput = {
  cpuCount: number;
  /** `os.loadavg()`, or `[0,0,0]` on a platform without one. */
  loadavg: readonly number[];
  memTotalBytes: number;
  memFreeBytes: number;
  disk?: DiskUsageLike | null;
};

/**
 * Turn raw machine numbers into the shape the panels render.
 *
 * Everything is clamped here rather than at the point of display, so a weird
 * answer from `os` (a zero on Windows, a missing field, a `free` larger than
 * `total`) can never reach a meter as a negative width or a 400% reading.
 */
export function buildLoad(input: LoadInput): ServerLoad {
  const cpuCount = Number.isFinite(input.cpuCount) && input.cpuCount >= 1 ? Math.floor(input.cpuCount) : 1;
  const at = (index: number) => {
    const value = Number(input.loadavg?.[index]);
    return Number.isFinite(value) && value > 0 ? Math.round(value * 100) / 100 : 0;
  };
  const load1 = at(0);
  const loadPct = loadPercent(load1, cpuCount);

  const totalBytes = Math.max(0, Math.round(Number(input.memTotalBytes) || 0));
  const freeBytes = clamp(Math.round(Number(input.memFreeBytes) || 0), 0, totalBytes);
  const usedBytes = totalBytes - freeBytes;

  return {
    cpuCount,
    load1,
    load5: at(1),
    load15: at(2),
    loadPercent: loadPct,
    band: loadBand(loadPct),
    memory: { totalBytes, usedBytes, freeBytes, usedPercent: percent(usedBytes, totalBytes) },
    disk: buildDisk(input.disk),
  };
}
