#!/usr/bin/env tsx
/**
 * Per-station resource caps: the numbers, the delegation gate, the spawn sites,
 * and the runtime diagnostic that reports what the kernel actually did.
 *
 *   npx tsx scripts/verify-engine-caps.ts
 *
 * The important case is the one the previous version of this test could not
 * prove: a stand-in directory must **not** be mistaken for an enforcing cgroup.
 * A plain directory accepts `mkdir` and file writes, so the old checks passed on
 * a host where nothing was capped. Here `openEngineCgroup` without
 * `assumeDelegated` is required to reject such a directory, the probe is required
 * to explain why, and the real host is asked for its verdict — which in a test
 * environment is usually "no delegated cgroup", reported as such.
 *
 * What still cannot be proven here is enforcement on a real systemd host: that
 * needs the host. `scripts/check-engine-caps.ts` and the Health tab are the
 * diagnostics that answer it at runtime.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  cgroupBase,
  cgroupRelativePath,
  cpuMaxValue,
  engineCaps,
  memoryMaxValue,
  openEngineCgroup,
  ownCgroupPath,
  pidCgroupPath,
  pidInCgroup,
  pidsMaxValue,
  probeBase,
  resetEngineBaseCache,
  resolveEngineBase,
  stationCgroupName,
} from "../src/lib/engine-limits";
import {
  capsVerdict,
  cpuPercentOf,
  engineKeysFor,
  inspectStationCaps,
  limitCapped,
  memoryMbOf,
  type CapsEngineRow,
} from "../src/lib/engine-caps-report";

let checks = 0;
let failures = 0;

function check(name: string, ok: boolean, detail?: unknown): void {
  checks += 1;
  if (ok) console.log(`  ok    ${name}`);
  else {
    failures += 1;
    console.error(`  FAIL  ${name}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
  }
}

function section(title: string): void {
  console.log(`\n${title}`);
}

const read = (file: string): string => fs.readFileSync(path.join(process.cwd(), file), "utf8");
const env = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({ ...extra } as NodeJS.ProcessEnv);

section("The numbers");

check("Liquidsoap's default is the memory a 320 kbps AutoDJ needs", engineCaps("liquidsoap", env()).memoryMb === 384);
check("a video bridge gets the largest budget", engineCaps("video", env()).memoryMb === 768);
check("the station's stream server is cheap and must not be starved", engineCaps("icecast", env()).cpuPercent === 50);
check(
  "every kind declares all three limits",
  (["liquidsoap", "icecast", "hls", "video", "ffmpeg", "browser"] as const).every((k) => {
    const caps = engineCaps(k, env());
    return caps.memoryMb > 0 && caps.cpuPercent > 0 && caps.pids > 0;
  })
);
check("ENGINE_MEMORY_MB overrides every kind", engineCaps("liquidsoap", env({ ENGINE_MEMORY_MB: "640" })).memoryMb === 640);
check("ENGINE_CPU_PERCENT overrides every kind", engineCaps("video", env({ ENGINE_CPU_PERCENT: "400" })).cpuPercent === 400);
check("ENGINE_PIDS overrides every kind", engineCaps("ffmpeg", env({ ENGINE_PIDS: "24" })).pids === 24);
check("junk falls back to the default rather than removing the cap", engineCaps("liquidsoap", env({ ENGINE_MEMORY_MB: "lots" })).memoryMb === 384);
check("a claim of zero is clamped up, never read as unlimited", engineCaps("liquidsoap", env({ ENGINE_MEMORY_MB: "0" })).memoryMb === 32);
check("an enormous claim is clamped down to the band", engineCaps("video", env({ ENGINE_CPU_PERCENT: "99999" })).cpuPercent === 1600);
check("memory.max is megabytes", memoryMaxValue(384) === "384M");
check("cpu.max is quota and period", cpuMaxValue(100) === "100000 100000");
check("two cores is twice the quota", cpuMaxValue(200) === "200000 100000");
check("half a core is half the quota", cpuMaxValue(50) === "50000 100000");
check("pids.max is a count", pidsMaxValue(128) === "128");

section("Finding the panel's own cgroup");

check("a cgroup v2 line is parsed", ownCgroupPath("0::/system.slice/letsstreamit.service\n") === "/system.slice/letsstreamit.service");
check("a cgroup v1 host has no v2 line", ownCgroupPath("12:memory:/x\n11:cpu:/y\n") === null);
check("an empty procfs is nothing", ownCgroupPath("") === null);
check("the base joins the root and the panel's own path", (() => {
  const base = cgroupBase(env({ ENGINE_CGROUP_ROOT: "/sys/fs/cgroup" }));
  return base === null || base.startsWith("/sys/fs/cgroup");
})());
check(
  "a station's cgroup name is filesystem-safe and stable",
  stationCgroupName("0F3E5C1A-AAAA-bbbb-cccc-1234567890ab", "liquidsoap") === "engine-liquidsoap-0f3e5c1a-aaaa-bbbb-cccc-1234567890ab"
);
check(
  "a hostile key cannot escape the subtree",
  !stationCgroupName("../../etc", "ffmpeg").includes("/") && stationCgroupName("../../etc", "ffmpeg").startsWith("engine-ffmpeg-")
);
check("an empty key still names a directory", stationCgroupName("", "hls") === "engine-hls-station");

section("The delegation gate (a plain directory must not pass)");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lsi-caps-"));

const plain = path.join(root, "plain");
fs.mkdirSync(plain);
const plainProbe = probeBase(plain);
check("a plain directory is refused", plainProbe.ok === false, plainProbe);
check("the refusal says it is not a cgroup", /not a cgroup v2 directory/.test(plainProbe.reason), plainProbe.reason);
check(
  "and openEngineCgroup will not use it without an explicit test override",
  openEngineCgroup("station-a", "liquidsoap", { base: plain }) === null
);

// A directory that has controllers but whose child cgroups lack the control
// files: exactly what a stand-in looks like. mkdir works, limits do not.
const fake = path.join(root, "fake");
fs.mkdirSync(fake);
fs.writeFileSync(path.join(fake, "cgroup.controllers"), "memory cpu pids\n");
// Controllers already enabled, as a delegated real cgroup would report them.
fs.writeFileSync(path.join(fake, "cgroup.subtree_control"), "memory cpu pids\n");
fs.writeFileSync(path.join(fake, "cgroup.procs"), "");
const fakeProbe = probeBase(fake);
check("a directory whose children have no memory.max is refused", fakeProbe.ok === false, fakeProbe);
check("and the reason names the missing controller file", /memory\.max/.test(fakeProbe.reason), fakeProbe.reason);

// The guard that protects /system.slice: never move processes the panel does
// not own, and never enable controllers in a cgroup that holds them.
const foreign = path.join(root, "foreign");
fs.mkdirSync(foreign);
fs.writeFileSync(path.join(foreign, "cgroup.controllers"), "memory cpu pids\n");
fs.writeFileSync(path.join(foreign, "cgroup.subtree_control"), "");
fs.writeFileSync(path.join(foreign, "cgroup.procs"), "1\n");
// Read-only subtree_control: enabling fails, which is what pushes the probe into
// the "whose processes are these?" check instead of silently proceeding.
fs.chmodSync(path.join(foreign, "cgroup.subtree_control"), 0o444);
const foreignProbe = probeBase(foreign);
check("a cgroup holding another service's processes is refused", foreignProbe.ok === false, foreignProbe);
check("the refusal says whose processes stopped it", /process\(es\) this panel does not own/.test(foreignProbe.reason), foreignProbe.reason);
fs.chmodSync(path.join(foreign, "cgroup.subtree_control"), 0o644);

const missingController = path.join(root, "no-memory");
fs.mkdirSync(missingController);
fs.writeFileSync(path.join(missingController, "cgroup.controllers"), "cpu pids\n");
const missingProbe = probeBase(missingController);
check("a subtree without the memory controller is refused", missingProbe.ok === false, missingProbe);
check("and says which controller the parent must delegate", /no memory controller/.test(missingProbe.reason), missingProbe.reason);

section("This host's verdict, as the panel will report it");

resetEngineBaseCache();
const host = resolveEngineBase();
check("the resolver answers, with a reason when there is no cap", host.base !== null || host.reason.length > 0, host);
if (host.base === null) {
  check(
    "in this environment the honest answer is 'no usable cgroup', with the kernel's reason",
    /permission|access|delegat|not a cgroup|does not exist/i.test(host.reason),
    host.reason
  );
}
check(
  "a station on a host with no cgroup reports 'unsupported', not 'enforced'",
  (() => {
    const report = inspectStationCaps({ id: "station-x" }, { base: null });
    return report.verdict === "unsupported" && report.rows.length === 0;
  })()
);

section("Limits are written, read back, and can fail loudly");

const good = openEngineCgroup("station-a", "liquidsoap", { base: root, assumeDelegated: true });
check("a test stand-in creates the directory", Boolean(good) && fs.existsSync(good!.dir));
check("every limit was applied", good!.enforced && good!.errors.length === 0, good!.errors);
check("memory.max holds the kind's budget", fs.readFileSync(path.join(good!.dir, "memory.max"), "utf8") === "384M");
check("cpu.max holds the quota", fs.readFileSync(path.join(good!.dir, "cpu.max"), "utf8") === "100000 100000");
check("pids.max holds the count", fs.readFileSync(path.join(good!.dir, "pids.max"), "utf8") === "128");
check("the pid hand-off writes cgroup.procs", good!.apply(4242));
check("a nonsense pid is refused", good!.apply(0) === false);
check("close removes a stand-in directory", (() => {
  good!.close();
  return !fs.existsSync(good!.dir);
})());

const brokenFirst = openEngineCgroup("station-b", "hls", { base: root, assumeDelegated: true })!;
fs.rmSync(path.join(brokenFirst.dir, "memory.max"), { force: true });
fs.mkdirSync(path.join(brokenFirst.dir, "memory.max"));
const brokenAgain = openEngineCgroup("station-b", "hls", { base: root, assumeDelegated: true });
check("a limit that cannot be written is not reported as enforced", brokenAgain!.enforced === false, brokenAgain!.errors);
check("and the error names the file", brokenAgain!.errors.some((e) => e.startsWith("memory.max")), brokenAgain!.errors);

check(
  "the mount path and the kernel's relative path are compared correctly",
  cgroupRelativePath("/sys/fs/cgroup/freebuff/abc/engine-liquidsoap-x") === "/freebuff/abc/engine-liquidsoap-x" &&
    cgroupRelativePath("/var/lib/something") === null
);
check(
  "a pid's real cgroup is read from /proc",
  (() => {
    const own = cgroupBase();
    // /proc/self/cgroup and /proc/self/stat are readable everywhere; the cgroup
    // mount may not be, so both the positive and the negative are asserted when
    // it is.
    if (own) return pidInCgroup(process.pid, own);
    return pidCgroupPath(process.pid) !== null;
  })()
);
check("a made-up cgroup is never where the process is", pidInCgroup(process.pid, path.join(root, "not-ours")) === false);

fs.rmSync(root, { recursive: true, force: true });

section("Reading the diagnostic");

check("'max' is not a cap", limitCapped("max") === false && limitCapped("max 100000") === false);
check("a real limit is a cap", limitCapped("384M") && limitCapped("134217728") && limitCapped("128"));
check("a missing file is not a cap", !limitCapped(null) && !limitCapped(""));
check("cpu percent is read from cpu.max", cpuPercentOf("50000 100000") === 50 && cpuPercentOf("100000 100000") === 100);
check("an unlimited cpu.max has no percent", cpuPercentOf("max 100000") === null);
check("memory is read in MB", memoryMbOf("402653184") === 384 && memoryMbOf("max") === null);
check(
  "the video bridge is looked up by stream key, everything else by station id",
  (() => {
    const keys = engineKeysFor({ id: "st-1", streamKey: "sk-9" });
    const byKind = Object.fromEntries(keys.map((k) => [k.kind, k.key]));
    return byKind.liquidsoap === "st-1" && byKind.video === "sk-9";
  })()
);

function row(over: Partial<CapsEngineRow>): CapsEngineRow {
  return {
    kind: "liquidsoap",
    dir: "/x",
    present: true,
    pids: [10],
    misplaced: [],
    limits: { memory: "402653184", cpu: "100000 100000", pids: "128" },
    enforced: true,
    note: "enforced",
    ...over,
  };
}

check("all running engines capped is 'enforced'", capsVerdict([row({})]).verdict === "enforced");
check("no running engine is 'idle'", capsVerdict([row({ pids: [], enforced: false })]).verdict === "idle");
check("one of two capped is 'partial'", capsVerdict([row({}), row({ kind: "hls", enforced: false, limits: { memory: "max", cpu: "max", pids: "max" } })]).verdict === "partial");
check("nothing capped is 'uncapped'", capsVerdict([row({ enforced: false, limits: { memory: "max", cpu: "max", pids: "max" } })]).verdict === "uncapped");
check(
  "a process found outside its cgroup is 'uncapped' even if the files look right",
  capsVerdict([row({ misplaced: [{ pid: 10, actual: "/system.slice/other.service" }], note: "pid 10 is actually in /system.slice/other.service" })]).verdict === "uncapped"
);
check("the verdict sentence names the pid", capsVerdict([row({})]).detail.includes("pid 10"));
check(
  "and names where a misplaced process actually is",
  capsVerdict([row({ misplaced: [{ pid: 10, actual: "/x/y" }], note: "pid 10 is actually in /x/y" })]).detail.includes("/x/y")
);

section("The diagnostic sees uncapped processes in a stand-in tree");

const tree = fs.mkdtempSync(path.join(os.tmpdir(), "lsi-report-"));
const stationId = "station-a";
const dir = path.join(tree, stationCgroupName(stationId, "liquidsoap"));
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, "memory.max"), "402653184");
fs.writeFileSync(path.join(dir, "cpu.max"), "100000 100000");
fs.writeFileSync(path.join(dir, "pids.max"), "128");
fs.writeFileSync(path.join(dir, "cgroup.procs"), "1\n");
const synthetic = inspectStationCaps({ id: stationId }, { base: tree });
check("the report reads the limits it finds", synthetic.rows[0].limits.memory === "402653184");
check("a pid the kernel says is elsewhere is reported misplaced", synthetic.rows[0].misplaced.length === 1 && synthetic.rows[0].misplaced[0].pid === 1);
check("so the verdict is not 'enforced'", synthetic.verdict === "uncapped", synthetic.verdict);
check("and the detail says where the pid really is", synthetic.detail.includes("actually in"), synthetic.detail);

fs.rmSync(tree, { recursive: true, force: true });

section("Every station engine goes through the cap");

const streams = read("src/lib/streams.ts");
check("the spawn helper takes a cap", /function spawnDetached\([\s\S]{0,400}cap: \{ key: string; kind: EngineKind \}/.test(streams));
check(
  "all five station processes are capped at their own kind",
  ["liquidsoap", "icecast", "hls"].every((kind) => streams.includes(`kind: "${kind}"`)) && (streams.match(/spawnDetached\(/g) ?? []).length === 6
);
check("the audio engine is not spawned raw any more", !/\bspawn\(/.test(streams));
check("the video bridge is capped per stream key", read("src/lib/video.ts").includes("key: streamKey") && read("src/lib/video.ts").includes("spawnCapped("));
check("the test signal is capped under its station", /key: stationId, kind: "ffmpeg"/.test(read("src/lib/video.ts")));
check("a simulcast relay is capped under the carrying station", /key: target\.id/.test(read("src/lib/simulcast.ts")));
check("a browser session's encoder is capped under its station", /key: st\.id/.test(read("src/lib/browser-source.ts")));
check("only the shared ingest process — not a station's — is still a raw spawn", (read("src/lib/video.ts").match(/\bspawn\(/g) ?? []).length === 1);
check("an uncapped start carries the reason, not just \"uncapped\"", read("src/lib/engine-limits.ts").includes("started uncapped: ${reason"));

section("The runtime diagnostic is wired in");

check("the Health tab renders the caps report", read("src/app/dashboard/stations/[id]/health/page.tsx").includes("<EngineCapsCard"));
check("the card reads the kernel's view, not the panel's intent", read("src/components/engine-caps-card.tsx").includes("inspectStationCaps("));
check("the report compares /proc/<pid>/cgroup", read("src/lib/engine-caps-report.ts").includes("pidInCgroup("));
check("and reads the limit files", read("src/lib/engine-caps-report.ts").includes("memory.max"));
check("there is a CLI for the host", read("package.json").includes('"check:caps"') && fs.existsSync(path.join(process.cwd(), "scripts/check-engine-caps.ts")));
check("the CLI exits non-zero when a station is uncapped", read("scripts/check-engine-caps.ts").includes("process.exit(1)"));

section("The installer delegates the subtree");

const installer = read("public/install.sh");
check("the unit delegates its cgroup", installer.includes("Delegate=yes"));
check("and asks for a subgroup on systemd 254+", installer.includes("DelegateSubgroup=panel") && /SYSTEMD_MAJOR[\s\S]{0,200}254/.test(installer));
check("older systemd gets the panel's own evacuation instead", installer.includes("needs systemd 254+"));

console.log(`\n${checks} checks · ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
process.exit(failures === 0 ? 0 : 1);
