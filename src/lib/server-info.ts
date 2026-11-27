/**
 * This server, as the panel sees it — the machine behind **Admin → System
 * overview** and the volume a station's AutoDJ library lives on.
 *
 * Two questions, one module:
 *
 *   1. **How is the box doing?** `serverLoad()` reads the kernel's own load
 *      averages, memory and the volume the panel keeps its data on, and hands
 *      them to `buildLoad()` (src/lib/server-load.ts) so the thresholds and the
 *      wording are decided in one pure place rather than here.
 *   2. **What is this box?** `serverInfo()` names the host, the distribution
 *      (from `/etc/os-release`), the kernel, the CPU model and count, the Node
 *      release and the data directory — the facts an operator needs when
 *      reporting a problem, and the ones that cannot be guessed from the
 *      dashboard.
 *
 * Server-only (`node:os`, `node:fs`); nothing here imports the panel's database
 * or its process wrappers, so it can be called from a health route, a station
 * page or a verify script without side effects. The pure half lives in
 * src/lib/server-load.ts because the components that draw this are client
 * components.
 *
 * `os.loadavg()` answers `[0,0,0]` on platforms without a load average (Windows)
 * — that is reported as an idle box rather than as an error, because it is
 * genuinely not a load figure, and the panel is not a Windows host.
 */

import fs from "node:fs";
import os from "node:os";
import { buildLoad, type ServerLoad } from "./server-load";

export type ServerInfo = {
  host: string;
  /** `process.platform` — "linux" on every supported install. */
  platform: string;
  /** The distribution's own name from `/etc/os-release`, "" when unreadable. */
  os: string;
  /** The kernel release, e.g. "5.15.0-113-generic". */
  kernel: string;
  /** `process.arch` — "x64", "arm64". */
  arch: string;
  cpuModel: string;
  cpuCount: number;
  node: string;
  /** Seconds this panel process has been up. */
  uptimeSec: number;
  /** Where media, engine runtime and certs live (see `BASE_DIR` in streams.ts). */
  dataDir: string;
  load: ServerLoad;
};

export type DiskUsage = {
  totalBytes: number;
  /** What is on the volume — `df`'s *Used*. */
  usedBytes: number;
  /** Space an ordinary writer may still use — `df`'s *Avail*. */
  freeBytes: number;
};

/**
 * Size, used and free space of the **volume** holding `dir`, or null when the
 * platform will not say.
 *
 * `bavail` (and not `bfree`) is the free figure: `bfree` counts the blocks
 * reserved for root, which an upload to a station's library cannot have — the
 * upload guard would refuse the write, so promising them to an operator would
 * be a lie. The gap between `total` and `used + free` is exactly that reserve.
 *
 * A directory that does not exist is answered as null rather than created:
 * this is a read-only measurement, and the callers that need the directory
 * (`mediaDir`, `stationDir`) make it themselves.
 */
export function diskUsage(dir: string): DiskUsage | null {
  try {
    const stat = fs.statfsSync(dir);
    const bsize = Number(stat.bsize);
    const totalBytes = Number(stat.blocks) * bsize;
    if (!Number.isFinite(totalBytes) || totalBytes <= 0 || !Number.isFinite(bsize) || bsize <= 0) {
      return null;
    }
    const usedBytes = (Number(stat.blocks) - Number(stat.bfree)) * bsize;
    const freeBytes = Number(stat.bavail) * bsize;
    return {
      totalBytes: Math.round(totalBytes),
      usedBytes: Math.round(Number.isFinite(usedBytes) && usedBytes > 0 ? usedBytes : 0),
      freeBytes: Math.round(Number.isFinite(freeBytes) && freeBytes > 0 ? freeBytes : 0),
    };
  } catch {
    return null;
  }
}

/** The disk half of the load block, or null when it cannot be measured. */
export function serverDisk(dir: string): DiskUsage | null {
  return diskUsage(dir);
}

/** The distribution's own name, e.g. `Ubuntu 22.04.5 LTS`; "" when unreadable. */
export function distributionName(): string {
  try {
    const raw = fs.readFileSync("/etc/os-release", "utf8");
    const match = /^PRETTY_NAME\s*=\s*"?([^"\n]+)"?\s*$/m.exec(raw);
    return match ? match[1].trim() : "";
  } catch {
    return "";
  }
}

/**
 * The current load of this process's machine, measured on `dataDir`'s volume.
 *
 * Memory is `total - free` from `os.freemem()`, which is what the kernel holds
 * free right now — page cache counts as used. That is the honest reading for
 * "is this box under pressure": a cache-heavy box is not starving, but the
 * dashboard's number matching `free -m` is worth more than a discount nobody
 * can reproduce.
 */
export function serverLoad(dataDir: string): ServerLoad {
  return buildLoad({
    cpuCount: os.cpus().length,
    loadavg: os.loadavg(),
    memTotalBytes: os.totalmem(),
    memFreeBytes: os.freemem(),
    disk: serverDisk(dataDir),
  });
}

/** This server, named. See the module comment for what each field is. */
export function serverInfo(dataDir: string): ServerInfo {
  const cpus = os.cpus();
  const model = (cpus[0]?.model || "").trim();
  return {
    host: os.hostname() || "unknown host",
    platform: process.platform,
    os: distributionName(),
    kernel: os.release(),
    arch: process.arch,
    // "Intel(R) Xeon(R) Platinum 8171M CPU @ 2.60GHz" — collapse the padding the
    // CPU reports and the "(R)" noise nobody needs in a table cell.
    cpuModel: model ? model.replace(/\s+/g, " ").replace(/\((?:R|TM|C)\)/gi, "").trim() : "Unknown CPU",
    cpuCount: cpus.length,
    node: process.version,
    uptimeSec: Math.round(process.uptime()),
    dataDir,
    load: serverLoad(dataDir),
  };
}
