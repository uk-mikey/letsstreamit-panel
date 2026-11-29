/**
 * What the machine says about a station's engine caps — as opposed to what the
 * panel intended.
 *
 * The temporary-directory test that ships with the verifier proves the panel
 * writes the right files; it cannot prove a real host enforces them. This module
 * answers the real question by reading the kernel: which cgroup each pid is
 * actually in (`/proc/<pid>/cgroup`), and what the limit files in that cgroup
 * read back as. It is used by the station's Health tab and by
 * `npm run check:caps`.
 *
 * Three outcomes matter, and they are kept distinct on purpose:
 *
 *   * `enforced` — the engine is in its station cgroup and the limits are real.
 *   * `partial`  — some engines are, some are not (usually one kind failed to
 *     start under the cap while the others were fine).
 *   * `uncapped` — the engine is running outside its cgroup, or its cgroup's
 *     limits are `max`. This is the silent degradation the diagnostic exists to
 *     surface; the reason travels with it.
 *
 * `unsupported` is the honest fourth answer: this host cannot cap at all (no
 * cgroup v2, no delegation, no permission), so nothing is claimed.
 */
import fs from "node:fs";
import path from "node:path";
import {
  cgroupPids,
  pidInCgroup,
  pidCgroupPath,
  resolveEngineBase,
  stationCgroupName,
  type EngineKind,
} from "./engine-limits";

export type CapsLimit = "memory" | "cpu" | "pids";

export type CapsEngineRow = {
  kind: EngineKind;
  dir: string;
  /** The cgroup directory exists (the engine was started under the cap). */
  present: boolean;
  pids: number[];
  /** Pids that are not in this directory according to the kernel. */
  misplaced: { pid: number; actual: string | null }[];
  limits: Record<CapsLimit, string | null>;
  /** Every limit reads back as a real cap (not `max`, not missing). */
  enforced: boolean;
  note: string;
};

export type CapsVerdict = "enforced" | "partial" | "uncapped" | "idle" | "unsupported";

export type CapsReport = {
  base: string | null;
  rows: CapsEngineRow[];
  verdict: CapsVerdict;
  detail: string;
};

/** The cgroup keys a station's engines use. The video bridge is keyed by stream key. */
export function engineKeysFor(st: { id: string; streamKey?: string | null }): { kind: EngineKind; key: string }[] {
  return [
    { kind: "liquidsoap", key: st.id },
    { kind: "icecast", key: st.id },
    { kind: "hls", key: st.id },
    { kind: "ffmpeg", key: st.id },
    { kind: "browser", key: st.id },
    { kind: "video", key: st.streamKey || st.id },
  ];
}

/** Does a limit file's content mean "capped"? `max` (and an empty read) does not. */
export function limitCapped(raw: string | null): boolean {
  const value = (raw ?? "").trim();
  if (!value) return false;
  if (value === "max") return false;
  // cpu.max "max 100000" is unlimited too.
  if (/^max\b/.test(value)) return false;
  return true;
}

/** Percent of one core from `cpu.max` ("50000 100000" = 50%). */
export function cpuPercentOf(raw: string | null): number | null {
  const value = (raw ?? "").trim();
  if (!value || value.startsWith("max")) return null;
  const [quota, period] = value.split(/\s+/).map(Number);
  if (!Number.isFinite(quota) || !Number.isFinite(period) || period <= 0) return null;
  return Math.round((quota / period) * 100);
}

/** MB from `memory.max` bytes. */
export function memoryMbOf(raw: string | null): number | null {
  const value = Number((raw ?? "").trim());
  if (!Number.isFinite(value) || value <= 0) return null;
  return Math.round(value / (1024 * 1024));
}

function readLimit(dir: string, file: string): string | null {
  try {
    return fs.readFileSync(path.join(dir, file), "utf8").trim();
  } catch {
    return null;
  }
}

function inspectRow(
  st: { id: string; streamKey?: string | null },
  base: string,
  kind: EngineKind,
  key: string
): CapsEngineRow {
  const dir = path.join(base, stationCgroupName(key, kind));
  const present = fs.existsSync(dir);
  const pids = present ? cgroupPids(dir) : [];
  const misplaced = pids
    .filter((pid) => !pidInCgroup(pid, dir))
    .map((pid) => ({ pid, actual: pidCgroupPath(pid) }));
  const limits: Record<CapsLimit, string | null> = {
    memory: present ? readLimit(dir, "memory.max") : null,
    cpu: present ? readLimit(dir, "cpu.max") : null,
    pids: present ? readLimit(dir, "pids.max") : null,
  };
  const enforced = (["memory", "cpu", "pids"] as CapsLimit[]).every((limit) => limitCapped(limits[limit]));

  let note = "";
  if (!present) note = "not running under a cap";
  else if (pids.length === 0) note = "cgroup present, no process";
  else if (misplaced.length > 0) note = `pid ${misplaced[0].pid} is actually in ${misplaced[0].actual ?? "an unknown cgroup"}`;
  else if (!enforced) {
    const flat = (["memory", "cpu", "pids"] as CapsLimit[]).filter((l) => !limitCapped(limits[l]));
    note = `${flat.join("/")} limit is missing or unlimited`;
  } else note = "enforced";

  return {
    kind,
    dir,
    present,
    pids,
    misplaced,
    limits,
    enforced,
    note,
  };
}

/**
 * Collapse the rows into one verdict and one sentence.
 *
 * Pure over the rows (which are already read from the kernel), so the verifier
 * can prove the four outcomes without a real cgroup to run them on.
 */
export function capsVerdict(
  rows: CapsEngineRow[],
  base: string | null = null
): { verdict: CapsVerdict; detail: string } {
  const running = rows.filter((row) => row.pids.length > 0);
  const good = running.filter((row) => row.enforced && row.misplaced.length === 0);

  let verdict: CapsVerdict;
  if (running.length === 0) verdict = "idle";
  else if (good.length === running.length) verdict = "enforced";
  else if (good.length === 0) verdict = "uncapped";
  else verdict = "partial";

  const detail =
    running.length === 0
      ? `No engine is running under ${base ?? "the cgroup"}/engine-* for this station yet.`
      : running
          .map((row) => {
            if (row.misplaced.length > 0) return `${row.kind}: ${row.note}`;
            if (!row.enforced) return `${row.kind} (pid ${row.pids.join(",")}): ${row.note}`;
            return `${row.kind} (pid ${row.pids.join(",")}): memory.max=${row.limits.memory}, cpu.max=${row.limits.cpu}, pids.max=${row.limits.pids}`;
          })
          .join(" · ");

  return { verdict, detail };
}

/**
 * Read the running truth for one station.
 *
 * `base` exists for tests and for the CLI's `--base` flag; production lets the
 * delegation resolver decide (its answer is cached, so this is cheap).
 */
export function inspectStationCaps(
  st: { id: string; streamKey?: string | null },
  options: { base?: string | null } = {}
): CapsReport {
  const resolved = options.base !== undefined ? { base: options.base, reason: options.base ? "" : "no cgroup base" } : resolveEngineBase();
  if (!resolved.base) {
    return {
      base: null,
      rows: [],
      verdict: "unsupported",
      detail: `This host cannot cap engines: ${resolved.reason}. The unit needs Delegate=yes (and DelegateSubgroup=panel on systemd 254+).`,
    };
  }

  const rows = engineKeysFor(st).map(({ kind, key }) => inspectRow(st, resolved.base!, kind, key));
  const { verdict, detail } = capsVerdict(rows, resolved.base);

  return { base: resolved.base, rows, verdict, detail };
}
