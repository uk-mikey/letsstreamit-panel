/**
 * Per-station resource caps around the engine spawns.
 *
 * One panel host runs every station's Liquidsoap, its HLS packager, its
 * simulcast ffmpeg and its video bridge. Without a cap, a single run-away
 * process — a malformed playlist loop, a 4K test signal, a stuck encoder —
 * takes the memory of the whole panel and with it every other station on the
 * host.
 *
 * How it works
 * ------------
 * The panel creates a cgroup under a cgroup it has been delegated, writes
 * `memory.max`, `cpu.max` and `pids.max`, spawns the engine and moves just that
 * process into it. Its children inherit the cgroup, so a Liquidsoap that forks
 * an encoder cannot escape the cap by accident.
 *
 * Why this file is careful
 * ------------------------
 * The first version of this wrote the limits and moved the process, and if the
 * kernel refused the writes it just logged a line — leaving a process that
 * *looked* capped in `ps` and was not. That is worse than no cap, because it is
 * a silent failure. So before a cgroup is used at all it is **proved**:
 *
 *   1. the controller must be delegated to this subtree (`cgroup.controllers`),
 *   2. controllers must be enabled in `cgroup.subtree_control` — which the
 *      kernel refuses while the cgroup has processes in it, so the panel's own
 *      processes are moved into a leaf child first (never anyone else's),
 *   3. a throwaway child cgroup is created, each limit is written and read back,
 *      and removed again,
 *   4. after the engine is placed, its `/proc/<pid>/cgroup` is read and compared.
 *
 * Any failure step returns "no cap here" with the reason attached — the engine
 * still starts, uncapped, and `src/lib/engine-caps-report.ts` and the Health tab
 * report exactly that.
 *
 * Only the panel's own cgroup is ever used. Its parent is deliberately not a
 * candidate: on a real host the parent of a service cgroup can be
 * `/system.slice`, and a slice belongs to systemd — enabling controllers there or
 * creating children in it would be interference, not delegation.
 */
import fs from "node:fs";
import path from "node:path";
import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";

/** The kinds of long-lived process a station starts. */
export type EngineKind = "liquidsoap" | "icecast" | "hls" | "video" | "ffmpeg" | "browser";

export type EngineCaps = {
  kind: EngineKind;
  memoryMb: number;
  /** Percent of one core; 100 = one full core, 200 = two. */
  cpuPercent: number;
  pids: number;
};

/**
 * What one station's share looks like when nobody has said otherwise.
 *
 * Liquidsoap is capped at 384 MB because a 320 kbps AutoDJ with crossfade holds
 * whole tracks in memory; the video bridge gets more because libx264 is the
 * expensive thing on a video host. `pids.max` is the run-away guard: a broken
 * encoder chain forking itself is what actually exhausts a host.
 */
const DEFAULTS: Record<EngineKind, Omit<EngineCaps, "kind">> = {
  liquidsoap: { memoryMb: 384, cpuPercent: 100, pids: 128 },
  // The station's stream server (Icecast 2/KH/RSAS or a Shoutcast DNAS) is the
  // cheapest process in the tree and the one that must never be starved.
  icecast: { memoryMb: 192, cpuPercent: 50, pids: 64 },
  hls: { memoryMb: 256, cpuPercent: 100, pids: 64 },
  video: { memoryMb: 768, cpuPercent: 200, pids: 128 },
  ffmpeg: { memoryMb: 256, cpuPercent: 100, pids: 64 },
  browser: { memoryMb: 512, cpuPercent: 100, pids: 128 },
};

const BANDS = {
  memoryMb: { min: 32, max: 16384 },
  cpuPercent: { min: 10, max: 1600 },
  pids: { min: 8, max: 4096 },
};

const CONTROLLERS = ["memory", "cpu", "pids"] as const;

function clamp(value: unknown, band: { min: number; max: number }, fallback: number): number {
  // A missing or unreadable value means "use the default". A number, even a
  // silly one, is an instruction: it is clamped into the band rather than
  // dropped, so a typo of 0 can never be read as "unlimited".
  if (value === undefined || value === null || value === "") return fallback;
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, band.min), band.max);
}

/**
 * The caps for one engine.
 *
 * `ENGINE_MEMORY_MB`, `ENGINE_CPU_PERCENT` and `ENGINE_PIDS` override every
 * kind, so an operator tuning a small VPS does it in one place; each is clamped
 * into a band that cannot be mistaken for "no limit".
 */
export function engineCaps(kind: EngineKind, env: NodeJS.ProcessEnv = process.env): EngineCaps {
  const base = DEFAULTS[kind];
  return {
    kind,
    memoryMb: clamp(env.ENGINE_MEMORY_MB, BANDS.memoryMb, base.memoryMb),
    cpuPercent: clamp(env.ENGINE_CPU_PERCENT, BANDS.cpuPercent, base.cpuPercent),
    pids: clamp(env.ENGINE_PIDS, BANDS.pids, base.pids),
  };
}

/** `memory.max` — bytes, with the `M` suffix the kernel accepts. */
export function memoryMaxValue(mb: number): string {
  return `${Math.max(1, Math.floor(mb))}M`;
}

/** The byte value a written `memory.max` reads back as. */
export function memoryMaxBytes(mb: number): number {
  return Math.max(1, Math.floor(mb)) * 1024 * 1024;
}

/** `cpu.max` — "<quota> <period>". 100% of one core is 100000/100000. */
export function cpuMaxValue(percent: number, period = 100_000): string {
  const quota = Math.max(1, Math.round((Math.max(1, percent) / 100) * period));
  return `${quota} ${period}`;
}

/** `pids.max`. */
export function pidsMaxValue(pids: number): string {
  return String(Math.max(1, Math.floor(pids)));
}

function readText(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function isDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** Why a path is not a usable directory — "does not exist" and "not allowed to
 * look" are very different problems to an operator, and both used to read the
 * same. */
function dirProblem(p: string): string {
  try {
    const stat = fs.statSync(p);
    return stat.isDirectory() ? "" : `${p} is not a directory`;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? "unknown error";
    return code === "ENOENT" ? `${p} does not exist` : `cannot access ${p} (${code})`;
  }
}

/** The own-cgroup path from `/proc/self/cgroup` (cgroup v2's `0::` line). */
export function ownCgroupPath(procSelfCgroup: string): string | null {
  const line = procSelfCgroup
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.startsWith("0::"));
  if (!line) return null;
  const rel = line.slice(3);
  if (!rel.startsWith("/")) return null;
  return rel;
}

/** Where the panel's own cgroup lives, or null when it cannot be determined. */
export function cgroupBase(env: NodeJS.ProcessEnv = process.env): string | null {
  const root = env.ENGINE_CGROUP_ROOT || "/sys/fs/cgroup";
  const own = ownCgroupPath(readText("/proc/self/cgroup") ?? "");
  if (!own) return null;
  return path.join(/* turbopackIgnore: true */ root, own);
}

/** Pids listed in a cgroup directory. Empty on a missing or unreadable file. */
export function cgroupPids(dir: string): number[] {
  const raw = readText(path.join(dir, "cgroup.procs"));
  if (!raw) return [];
  return raw
    .split("\n")
    .map((line) => Number(line.trim()))
    .filter((pid) => Number.isInteger(pid) && pid > 0);
}

/** The cgroup path a pid actually sits in, per the kernel (`/proc/<pid>/cgroup`). */
export function pidCgroupPath(pid: number): string | null {
  const raw = readText(`/proc/${pid}/cgroup`);
  if (!raw) return null;
  return ownCgroupPath(raw);
}

/**
 * A mount path as the cgroup-relative path `/proc/<pid>/cgroup` reports.
 *
 * The kernel says `/freebuff/abc/engine-liquidsoap-x`; the directory is
 * `/sys/fs/cgroup/freebuff/abc/engine-liquidsoap-x`. Comparing the two strings
 * directly would always fail, which is exactly the mistake this diagnostic
 * exists to catch.
 */
export function cgroupRelativePath(dir: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const root = (env.ENGINE_CGROUP_ROOT || "/sys/fs/cgroup").replace(/\/+$/, "");
  const normal = path.posix.normalize(dir);
  if (normal === root) return "/";
  if (!normal.startsWith(`${root}/`)) return null;
  return normal.slice(root.length);
}

/** Whether `pid`'s own cgroup is exactly `dir` — the kernel's answer, not ours. */
export function pidInCgroup(pid: number, dir: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const actual = pidCgroupPath(pid);
  if (!actual) return false;
  const relative = cgroupRelativePath(dir, env);
  if (!relative) return false;
  return path.posix.normalize(actual) === path.posix.normalize(relative);
}

/** The directory name one station's engines share. */
export function stationCgroupName(key: string, kind: EngineKind): string {
  const safe = key.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/-+/g, "-").slice(0, 40);
  return `engine-${kind}-${safe || "station"}`;
}

export type EngineCgroup = {
  dir: string;
  caps: EngineCaps;
  /** True when the directory is a kernel cgroup rather than a test stand-in. */
  real: boolean;
  /** Limits that could not be written or did not read back. */
  errors: string[];
  /** True only when every limit read back as written. */
  enforced: boolean;
  /** Move one pid and its future children into the cgroup. Verified. */
  apply(pid: number): boolean;
  /** Remove the directory once its processes are gone. Best effort. */
  close(): void;
};

// ---------------------------------------------------------------------------
// Delegation
// ---------------------------------------------------------------------------

type Attempt = { ok: boolean; reason: string };

const failure = (reason: string): Attempt => ({ ok: false, reason });

/** Is `pid` the panel itself or a descendant of it? */
function isOurs(pid: number): boolean {
  if (pid === process.pid) return true;
  let current = pid;
  for (let depth = 0; depth < 64; depth += 1) {
    const stat = readText(`/proc/${current}/stat`);
    if (!stat) return false;
    // The comm field may contain spaces and parentheses; ppid is the field after
    // the closing one.
    const close = stat.lastIndexOf(")");
    if (close === -1) return false;
    const fields = stat.slice(close + 2).split(" ");
    const ppid = Number(fields[1]);
    if (!Number.isInteger(ppid) || ppid <= 1) return false;
    if (ppid === process.pid) return true;
    current = ppid;
  }
  return false;
}

/**
 * Enable the three controllers on `base`, evacuating the panel's own processes
 * into `base/panel` first when the kernel refuses because base is not empty.
 *
 * Only the panel's own process tree is ever moved. A candidate that holds
 * somebody else's processes (for example `/system.slice`) is left alone and
 * reported as unusable, which is the whole point of checking rather than trying.
 */
function enableControllers(base: string): Attempt {
  const available = (readText(path.join(base, "cgroup.controllers")) ?? "").split(/\s+/).filter(Boolean);
  if (available.length === 0) return failure(`${base} is not a cgroup v2 directory`);
  const missing = CONTROLLERS.filter((c) => !available.includes(c));
  if (missing.length > 0) {
    return failure(
      `${base} has no ${missing.join("/")} controller delegated to it — the parent cgroup must enable it`
    );
  }

  const enabledNow = (): string[] =>
    (readText(path.join(base, "cgroup.subtree_control")) ?? "").split(/\s+/).filter(Boolean);
  const write = (controller: string): string | null => {
    try {
      fs.writeFileSync(path.join(base, "cgroup.subtree_control"), `+${controller}`);
      return null;
    } catch (err) {
      return (err as Error).message;
    }
  };

  const missingNow = CONTROLLERS.filter((c) => !enabledNow().includes(c));
  if (missingNow.length === 0) return { ok: true, reason: "" };

  let lastError = "";
  for (const controller of missingNow) {
    lastError = write(controller) ?? lastError;
  }
  if (CONTROLLERS.every((c) => enabledNow().includes(c))) return { ok: true, reason: "" };

  // "No internal processes": a domain controller cannot be enabled in a cgroup
  // that has processes attached. If they are all ours, move them into a leaf and
  // try again; if any are not, this cgroup is not ours to use.
  const pids = cgroupPids(base);
  const foreign = pids.filter((pid) => !isOurs(pid));
  if (foreign.length > 0) {
    return failure(
      `${base} holds ${foreign.length} process(es) this panel does not own, so it cannot be delegated here`
    );
  }
  const leaf = path.join(base, "panel");
  try {
    fs.mkdirSync(leaf, { recursive: true });
  } catch (err) {
    return failure(`could not create ${leaf}: ${(err as Error).message}`);
  }
  for (const pid of pids) {
    try {
      fs.writeFileSync(path.join(leaf, "cgroup.procs"), String(pid));
    } catch (err) {
      lastError = (err as Error).message;
    }
  }
  if (cgroupPids(base).length > 0) {
    return failure(
      `the kernel kept the panel's processes in ${base} (${lastError || "atomic move refused"}); set DelegateSubgroup=panel on the unit`
    );
  }
  for (const controller of CONTROLLERS) {
    if (!enabledNow().includes(controller)) lastError = write(controller) ?? lastError;
  }
  if (!CONTROLLERS.every((c) => enabledNow().includes(c))) {
    return failure(`could not enable controllers on ${base}: ${lastError || "refused"}`);
  }
  return { ok: true, reason: "" };
}

/**
 * Prove that a child cgroup created here can actually hold limits.
 *
 * Creating the child, writing each file and reading it back is the only claim
 * worth making: a directory that merely accepts `mkdir` proves nothing.
 */
export function probeBase(base: string): Attempt {
  const problem = dirProblem(base);
  if (problem) return failure(problem);
  try {
    fs.accessSync(base, fs.constants.W_OK);
  } catch {
    return failure(`permission denied writing ${base} — the panel's unit needs Delegate=yes`);
  }
  const enabled = enableControllers(base);
  if (!enabled.ok) return enabled;

  const dir = path.join(base, `.probe-${process.pid}-${Date.now().toString(36)}`);
  try {
    fs.mkdirSync(dir);
  } catch (err) {
    return failure(`cannot create a child cgroup under ${base}: ${(err as Error).message}`);
  }
  try {
    const wanted: [string, string][] = [
      ["memory.max", String(memoryMaxBytes(1))],
      ["cpu.max", cpuMaxValue(100)],
      ["pids.max", pidsMaxValue(16)],
    ];
    for (const [file, value] of wanted) {
      const target = path.join(dir, file);
      if (!fs.existsSync(target)) {
        return failure(
          `a child cgroup has no ${file} — the ${file.split(".")[0]} controller is not delegated to this subtree`
        );
      }
      try {
        fs.writeFileSync(target, value);
      } catch (err) {
        return failure(`could not write ${file}: ${(err as Error).message}`);
      }
      const back = (readText(target) ?? "").trim();
      if (back !== value) return failure(`${file} did not read back (got "${back}")`);
    }
    return { ok: true, reason: "" };
  } finally {
    try {
      fs.rmdirSync(dir);
    } catch {
      /* the kernel removes it with the last writer; leave it rather than throw */
    }
  }
}

type BaseResult = { base: string | null; reason: string };

let cachedBase: BaseResult | null = null;
let cachedAt = 0;
/** A failed delegation is retried after this long, not on every spawn. */
const FAILURE_TTL_MS = 60_000;

/** Drop the cached delegation decision (tests, and after an operator fixes the unit). */
export function resetEngineBaseCache(): void {
  cachedBase = null;
  cachedAt = 0;
}

/**
 * The candidate base: the panel's own cgroup, and nothing above it.
 *
 * A unit using `DelegateSubgroup=` puts the panel one level down, and that
 * subgroup is delegated to it — so the own path is still the right answer. A
 * slice root or the hierarchy root is refused outright: those are systemd's.
 */
export function engineBaseCandidates(env: NodeJS.ProcessEnv = process.env): string[] {
  const root = env.ENGINE_CGROUP_ROOT || "/sys/fs/cgroup";
  const own = ownCgroupPath(readText("/proc/self/cgroup") ?? "");
  if (!own) return [];
  if (own === "/" || own.endsWith(".slice")) return [];
  return [path.join(/* turbopackIgnore: true */ root, own)];
}

/**
 * The cgroup the panel may create engine cgroups in, with the reason when there
 * is none. Cached: success forever, failure for a minute.
 *
 * `ENGINE_CGROUP_ROOT` is honoured so the same code can be pointed at a
 * different mount, but a cgroup root that is not a real cgroup is rejected by
 * the probe rather than trusted.
 */
export function resolveEngineBase(env: NodeJS.ProcessEnv = process.env): BaseResult {
  const now = Date.now();
  if (cachedBase && (cachedBase.base !== null || now - cachedAt < FAILURE_TTL_MS)) return cachedBase;

  const root = env.ENGINE_CGROUP_ROOT || "/sys/fs/cgroup";
  const own = ownCgroupPath(readText("/proc/self/cgroup") ?? "");
  if (!own) {
    cachedBase = { base: null, reason: "no cgroup v2 line in /proc/self/cgroup" };
    cachedAt = now;
    return cachedBase;
  }
  if (!isDir(root)) {
    cachedBase = { base: null, reason: `${root} is not mounted` };
    cachedAt = now;
    return cachedBase;
  }

  const reasons: string[] = [];
  for (const candidate of engineBaseCandidates(env)) {
    const problem = dirProblem(candidate);
    if (problem) {
      reasons.push(problem);
      continue;
    }
    const probe = probeBase(candidate);
    if (probe.ok) {
      cachedBase = { base: candidate, reason: "" };
      cachedAt = now;
      return cachedBase;
    }
    reasons.push(`${candidate}: ${probe.reason}`);
  }

  cachedBase = {
    base: null,
    reason: reasons.join(" · ") || "no usable cgroup found",
  };
  cachedAt = now;
  return cachedBase;
}

// ---------------------------------------------------------------------------
// Per-station cgroups
// ---------------------------------------------------------------------------

function writeLimit(dir: string, file: string, value: string, errors: string[], label: string): boolean {
  try {
    fs.writeFileSync(path.join(dir, file), value);
  } catch (err) {
    errors.push(`${label}: ${(err as Error).message}`);
    return false;
  }
  const back = (readText(path.join(dir, file)) ?? "").trim();
  // The kernel accepts "384M" for memory.max but always reads back bytes; a
  // stand-in file, and any test fixture, keeps the string it was given. Both
  // count as applied — an unreadable or "max" answer does not.
  const bytes = Number(value.replace(/M$/, "")) * 1024 * 1024;
  const ok =
    back !== "" &&
    (file === "memory.max" ? back === value || Number(back) === bytes : back === value);
  if (!ok) errors.push(`${label}: wrote ${value}, kernel reports ${back || "nothing"}`);
  return ok;
}

/**
 * Create (or reuse) the cgroup for one station's engine and write its limits.
 *
 * Returns null when no cgroup can be proved usable here — the caller then starts
 * the engine uncapped, and `resolveEngineBase().reason` says why. `options.base`
 * and `options.assumeDelegated` exist for tests: the former points at a stand-in
 * directory, the latter skips the kernel probe (a plain directory has no
 * controllers to probe).
 */
export function openEngineCgroup(
  key: string,
  kind: EngineKind,
  options: { base?: string | null; env?: NodeJS.ProcessEnv; assumeDelegated?: boolean } = {}
): EngineCgroup | null {
  // A base that came from the resolver has already been proved (it caches the
  // result), so it is not probed again on every spawn. An explicitly supplied
  // base has not, which is the test path — and a stand-in directory must fail
  // that probe, not be trusted.
  const explicitBase = options.base !== undefined;
  const base = explicitBase ? options.base : resolveEngineBase(options.env).base;
  if (!base) return null;

  const dir = path.join(base, stationCgroupName(key, kind));
  const caps = engineCaps(kind, options.env);
  const errors: string[] = [];

  if (explicitBase && !options.assumeDelegated) {
    const probe = probeBase(base);
    if (!probe.ok) return null;
  }

  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    return null;
  }

  const wrote = [
    writeLimit(dir, "memory.max", memoryMaxValue(caps.memoryMb), errors, "memory.max"),
    writeLimit(dir, "cpu.max", cpuMaxValue(caps.cpuPercent), errors, "cpu.max"),
    writeLimit(dir, "pids.max", pidsMaxValue(caps.pids), errors, "pids.max"),
  ];
  const enforced = wrote.every(Boolean);
  const real = fs.existsSync(path.join(dir, "cgroup.procs"));

  return {
    dir,
    caps,
    real,
    errors,
    enforced,
    apply(pid: number): boolean {
      if (!Number.isFinite(pid) || pid <= 0) return false;
      try {
        fs.writeFileSync(path.join(dir, "cgroup.procs"), String(Math.floor(pid)));
      } catch (err) {
        errors.push(`cgroup.procs: ${(err as Error).message}`);
        return false;
      }
      // The kernel's own answer, not the write's: a successful write to a
      // directory that is not the process's cgroup would otherwise look fine.
      if (real && !pidInCgroup(Math.floor(pid), dir, options.env)) {
        errors.push(`pid ${pid} did not move into ${dir}`);
        return false;
      }
      return true;
    },
    close(): void {
      // rmdir, not rm -r, for a real cgroup: the kernel refuses while a process
      // is still inside, and that refusal is the correct behaviour (the cap
      // stays in force). A stand-in directory has ordinary files, so it is
      // removed recursively instead.
      try {
        if (real) fs.rmdirSync(dir);
        else fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* a process is still in it, or it is already gone */
      }
    },
  };
}

/**
 * `spawn` with the station's cap applied.
 *
 * The engine starts exactly as it did before; the only addition is the pid
 * hand-off to the cgroup immediately afterwards, and the directory removal when
 * it exits. A panel that cannot prove a cgroup gets an uncapped child and a line
 * in the caller's log carrying the reason — never a failed spawn, and never a
 * process that only looks capped.
 */
export function spawnCapped(
  bin: string,
  args: string[],
  options: SpawnOptions,
  cap: { key: string; kind: EngineKind; onNote?: (note: string) => void }
): ChildProcess {
  const group = openEngineCgroup(cap.key, cap.kind);
  let child: ChildProcess;
  try {
    child = spawn(bin, args, options);
  } catch (err) {
    // `spawn` throws synchronously only for invalid arguments; the cgroup was
    // already created, so it must not be left behind.
    group?.close();
    throw err;
  }

  if (!group) {
    const reason = resolveEngineBase().reason || "the station cgroup could not be created";
    cap.onNote?.(`[panel] ${cap.kind} started uncapped: ${reason}`);
  } else {
    if (!group.enforced) {
      cap.onNote?.(`[panel] ${cap.kind} cap not fully applied: ${group.errors.join("; ")}`);
    }
    if (child.pid && !group.apply(child.pid)) {
      cap.onNote?.(
        `[panel] could not move ${cap.kind} (pid ${child.pid}) into ${group.dir}: ${group.errors.slice(-1)[0] ?? "refused"}; running uncapped`
      );
    }
    // 'error' fires when the binary is missing or not executable — there is no
    // 'exit' then, so cleaning up only on exit would leave an empty cgroup
    // directory behind on every failed start.
    child.once("exit", () => group.close());
    child.once("error", () => group.close());
  }

  return child;
}
