#!/usr/bin/env tsx
/**
 * Installer · the build toolchain before `next build`.
 *
 * An update runs with NODE_ENV=production, so its plain `npm install` omits
 * devDependencies. 1.1.2's `prebuild` runs `tsx scripts/build-source-archive.ts`,
 * and `build_app` must notice the missing toolchain and run
 * `npm install --include=dev` before building. Without that guard a healthy
 * update dies with `sh: 1: tsx: not found` — the regression this file pins.
 *
 * The check lifts `build_app` out of public/install.sh and runs it against a
 * fake `npm`, so both branches are executed rather than grepped for.
 *
 *   npx tsx scripts/verify-installer.ts
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";

let checks = 0;
let failures = 0;

function check(name: string, ok: boolean, detail?: unknown): void {
  checks += 1;
  if (ok) console.log(`  PASS  ${name}`);
  else {
    failures += 1;
    console.log(`  FAIL  ${name}${detail === undefined ? "" : `  ${JSON.stringify(detail)}`}`);
  }
}

function section(title: string): void {
  console.log(`\n${title}`);
}

const root = process.cwd();
const installer = fs.readFileSync(path.join(root, "public", "install.sh"), "utf8");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as {
  scripts?: Record<string, string>;
  version?: string;
};

section("Installer · static contract");

// Production installs run with `--omit=dev`, so `tsx` is not there: a prebuild that
// calls it fails the whole build. The wrapper keeps tsx when it exists and falls back
// to the archive that is already checked in.
check(
  "prebuild runs without a devDependency, so a production install can build",
  pkg.scripts?.prebuild === "node scripts/prebuild.mjs" &&
    fs.existsSync(path.join(root, "scripts", "prebuild.mjs")),
  pkg.scripts?.prebuild
);

const buildAppMatch = /^build_app\(\) \{[\s\S]*?^\}/m.exec(installer);
check("public/install.sh has a build_app() function", Boolean(buildAppMatch));
if (!buildAppMatch) {
  console.log(`\n${checks} checks · ${failures + 1} CHECK(S) FAILED`);
  process.exit(1);
}
const buildApp = buildAppMatch[0];

check(
  "build_app checks for node_modules/tsx, not only the Tailwind plugin",
  /\[\s*!\s*-d\s+"\$APP_DIR\/node_modules\/tsx"\s*\]/.test(buildApp),
  buildApp.split("\n").filter((line) => line.includes("node_modules/"))
);
check(
  "and puts the devDependencies back before building",
  buildApp.includes("install --include=dev") && buildApp.includes("run build")
);
check(
  "the type check runs as its own step, and the build skips its own copy",
  buildApp.includes("run_build") &&
    /"\$NPM_BIN" run typecheck/.test(installer) &&
    /LST_SKIP_BUILD_TYPECHECK=1/.test(installer) &&
    installer.indexOf("run typecheck") < installer.indexOf("LST_SKIP_BUILD_TYPECHECK=1") &&
    /LST_SKIP_BUILD_TYPECHECK/.test(fs.readFileSync(path.join(root, "next.config.ts"), "utf8"))
);
check(
  "public/install.sh has a part-2-only build mode",
  /^if \[ "\$MODE" = "build" \]; then/m.test(installer) &&
    /^  build\) MODE="build" ;;$/m.test(installer) &&
    /usage: install\.sh \[install\|update\|build\|logs\|uninstall\]/.test(installer)
);
check(
  "an update names its two parts and can resume part 2 alone",
  /say "Part 1 of 2: app files and dependencies"/.test(installer) &&
    /say "Part 2 of 2: production build"/.test(installer) &&
    /part_two_command\(\)/.test(installer) &&
    /sh -s -- build/.test(installer)
);
section("Installer · `logs` prints the build log on the server");

// The point of the mode is that an operator does not have to know the folder
// the failed build used. The dispatch is lifted out of install.sh and run
// against a real log, so the path it prints and the lines it shows are executed
// rather than grepped for.
const findLog = /^find_build_log\(\) \{[\s\S]*?^\}/m.exec(installer)?.[0] ?? "";
const logsBlock =
  /^if \[ "\$MODE" = "logs" \]; then\n[\s\S]*?\n  exit 0\nfi\n/m.exec(installer)?.[0] ?? "";
check(
  "`logs` is a mode and the usage line lists it",
  /^  logs\) MODE="logs" ;;$/m.test(installer) &&
    /usage: install\.sh \[install\|update\|build\|logs\|uninstall\]/.test(installer),
  installer.split("\n").find((line) => line.includes("usage: install.sh"))
);
check(
  "the search covers APP_DIR, /root/letsstreamit and the unwritable-APP_DIR fallback",
  findLog.includes("$APP_DIR/build.log") &&
    findLog.includes("/root/letsstreamit/build.log") &&
    findLog.includes("/tmp/letsstreamit-build.log") &&
    logsBlock.includes('tail -n 30 "$BUILD_LOG_PATH"')
);

function runLogs(appDir: string): { status: number; out: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lss-logs-"));
  const script = path.join(dir, "logs.sh");
  fs.writeFileSync(
    script,
    [
      "set -eu",
      'say()  { printf "==> %s\\n" "$*"; }',
      'info() { printf "    %s\\n" "$*"; }',
      'INSTALL_URL="https://onair.letsstreamit.com/install.sh"',
      'BUILD_LOG="${BUILD_LOG:-$APP_DIR/build.log}"',
      'part_two_command() { printf \'curl -fsSL %s | sudo APP_DIR="%s" sh -s -- build\' "$INSTALL_URL" "$APP_DIR"; }',
      findLog,
      "MODE=logs",
      logsBlock,
      "",
    ].join("\n")
  );
  try {
    const out = execFileSync("sh", [script], {
      encoding: "utf8",
      stdio: "pipe",
      env: { ...process.env, APP_DIR: appDir, BUILD_LOG: "" },
    });
    return { status: 0, out };
  } catch (error) {
    const failure = error as { status?: number; stdout?: string; stderr?: string };
    return { status: failure.status ?? 1, out: `${failure.stdout ?? ""}${failure.stderr ?? ""}` };
  }
}

const loggedApp = fs.mkdtempSync(path.join(os.tmpdir(), "lss-app-"));
fs.writeFileSync(
  path.join(loggedApp, "build.log"),
  Array.from({ length: 40 }, (_, i) => `line-${i + 1}`).join("\n") + "\n"
);
const logged = runLogs(loggedApp);
const shown = logged.out.split("\n").filter((line) => /^    line-/.test(line));
check(
  "run for real, it prints the log path, so no folder has to be guessed",
  logged.status === 0 && logged.out.includes(path.join(loggedApp, "build.log")),
  logged.out.slice(0, 300)
);
check(
  "and the last 30 lines, not the whole log",
  shown.length === 30 && shown[0] === "    line-11" && shown[29] === "    line-40",
  { count: shown.length, first: shown[0], last: shown[29] }
);
const noLogApp = fs.mkdtempSync(path.join(os.tmpdir(), "lss-app-"));
const missing = runLogs(noLogApp);
check(
  "with no log it names the places it looked and the part-2 command, and exits 1",
  missing.status === 1 &&
    missing.out.includes("no build log found") &&
    missing.out.includes(path.join(noLogApp, "build.log")) &&
    missing.out.includes("sh -s -- build"),
  { status: missing.status, out: missing.out.slice(0, 300) }
);

// zram swap is compressed RAM; the whole point of counting swap is to know
// whether the kernel can put pages somewhere else. Reading it as 4 GB of
// headroom is how a 2 GB host skipped its swap file and lost the build.
const hostSwap = /^host_swap_mb\(\) \{[\s\S]*?^\}/m.exec(installer)?.[0] ?? "";
check("public/install.sh has a host_swap_mb() that names zram", Boolean(hostSwap) && hostSwap.includes("/dev/zram"));
function swapCase(swaps: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lss-swap-"));
  const file = path.join(dir, "swaps");
  const script = path.join(dir, "swap.sh");
  fs.writeFileSync(file, swaps);
  fs.writeFileSync(script, `set -eu\n${hostSwap}\nhost_swap_mb\n`);
  return execFileSync("sh", [script], {
    encoding: "utf8",
    env: { ...process.env, PROC_SWAPS: file },
  }).trim();
}
check(
  "zram alone is reported as no usable swap",
  swapCase("Filename\tType\tSize\tUsed\tPriority\n/dev/zram0\tpartition\t4194300\t0\t100\n") === "0"
);
check(
  "a swap file beside zram still counts, minus the zram part",
  swapCase(
    "Filename\tType\tSize\tUsed\tPriority\n/swapfile-letsstreamit\tfile\t2097148\t0\t-2\n/dev/zram0\tpartition\t4194300\t0\t100\n"
  ) === "2047"
);

section("Installer · a build that stops without writing BUILD_ID is a failure");

// Next 16.4's upgrade reminder stops `next build` after the compile and exits
// 0 with no build written. That was the whole 1.1.12 failure on a 2 GB host,
// so run_build itself has to prove that a build finished.
const runBuildFn = /^run_build\(\) \{[\s\S]*?^\}/m.exec(installer)?.[0] ?? "";
function buildCase(opts: { writeBuildId: boolean; status: number; failTypecheck?: boolean }): {
  status: number;
  log: string;
  calls: string[];
} {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lss-runbuild-"));
  const npm = path.join(dir, "npm");
  const callLog = path.join(dir, "npm.log");
  fs.writeFileSync(
    npm,
    [
      "#!/bin/sh",
      `printf '%s\\n' "$*" >> "$CALL_LOG"`,
      'case "$*" in *"run typecheck"*) [ -n "${FAIL_TYPECHECK:-}" ] && exit 2 ;; esac',
      // Only the build writes BUILD_ID, never the type check before it.
      opts.writeBuildId ? 'case "$*" in *"run build"*) mkdir -p .next && : > .next/BUILD_ID ;; esac' : ":",
      `exit ${opts.status}`,
      "",
    ].join("\n")
  );
  fs.chmodSync(npm, 0o755);
  const script = path.join(dir, "run.sh");
  fs.writeFileSync(
    script,
    [
      "set -u",
      'APP_DIR="$TEST_APP"',
      'NPM_BIN="$TEST_NPM"',
      'BUILD_LOG="$TEST_APP/build.log"',
      "DRY_RUN=0",
      "info() { :; }",
      runBuildFn,
      "run_build",
      "printf 'STATUS %s\\n' \"$?\"",
      "",
    ].join("\n")
  );
  try {
    const out = execFileSync("sh", [script], {
      encoding: "utf8",
      stdio: "pipe",
      env: {
        ...process.env,
        TEST_APP: dir,
        TEST_NPM: npm,
        CALL_LOG: callLog,
        FAIL_TYPECHECK: opts.failTypecheck ? "1" : "",
      },
      cwd: dir,
    });
    const logFile = path.join(dir, "build.log");
    return {
      status: Number(/STATUS (\d+)/.exec(out)?.[1] ?? 1),
      log: fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8") : "",
      calls: fs.existsSync(callLog)
        ? fs.readFileSync(callLog, "utf8").trim().split("\n").filter(Boolean)
        : [],
    };
  } catch (error) {
    const failure = error as { status?: number; stdout?: string; stderr?: string };
    return {
      status: failure.status ?? 1,
      log: `${failure.stdout ?? ""}${failure.stderr ?? ""}`,
      calls: [],
    };
  }
}
check(
  "a build that exits 0 without a BUILD_ID is reported as failed",
  buildCase({ writeBuildId: false, status: 0 }).status === 1
);
check(
  "and the log says why, so the next reader is not left with the compile warnings",
  buildCase({ writeBuildId: false, status: 0 }).log.includes("BUILD_ID was not written")
);
check("a build that writes BUILD_ID still succeeds", buildCase({ writeBuildId: true, status: 0 }).status === 0);
check("and a real failure keeps its own status", buildCase({ writeBuildId: true, status: 3 }).status === 3);
const ranBoth = buildCase({ writeBuildId: true, status: 0 });
check(
  "the type check runs first, then the build",
  ranBoth.calls[0] === "run typecheck" && ranBoth.calls.includes("run build"),
  ranBoth.calls
);
const badTypes = buildCase({ writeBuildId: true, status: 0, failTypecheck: true });
check(
  "a failed type check stops before the build",
  badTypes.status === 2 && !badTypes.calls.includes("run build"),
  { status: badTypes.status, calls: badTypes.calls }
);

check(
  "the memory helpers use a cgroup limit, not only /proc/meminfo",
  /host_mem_mb\(\)/.test(installer) &&
    installer.includes("/sys/fs/cgroup/memory.max") &&
    /build_failure_kind\(\)/.test(installer) &&
    installer.includes("Reached heap limit")
);
check(
  "RSAS is downloaded into /opt and gets its status templates beside webroot",
  /install_rsas\(\)/.test(installer) &&
    installer.includes("rsas-$RSAS_VERSION-linux_amd64.tar.gz") &&
    installer.includes("$RSAS_HOME/templates") &&
    installer.includes("$RSAS_HOME/webroot") &&
    installer.includes("RSAS_BIN") &&
    /install_rsas\n/.test(installer)
);

section("Installer · install report");

// One report per successful install, keyed by the machine's own id. The call is
// best effort: the installer runs under `set -eu`, so a failed report must not
// turn a finished install into an error, and a dry run must not report at all.
const reportInstallMatch = /^report_install\(\) \{[\s\S]*?^\}/m.exec(installer);
const reportInstall = reportInstallMatch?.[0] ?? "";
check("the installer has a report_install() function", Boolean(reportInstallMatch));
check(
  "and calls it from the install summary, exactly once",
  (installer.match(/^report_install$/gm) ?? []).length === 1
);
check(
  "it posts the fingerprint, version and domain to the install endpoint",
  reportInstall.includes("https://letsstreamit.com/install/report") &&
    reportInstall.includes("/etc/machine-id") &&
    reportInstall.includes("/sys/class/dmi/id/product_uuid") &&
    reportInstall.includes("PANEL_VERSION") &&
    reportInstall.includes("PANEL_DOMAIN")
);
check(
  "a failed report can never fail the install",
  reportInstall.includes("|| true") &&
    reportInstall.includes("--max-time 5") &&
    reportInstall.includes(">/dev/null 2>&1")
);
check("a dry run reports nothing", reportInstall.includes('"$DRY_RUN" = "1"'));
check("no persistent .install-id is written", !installer.includes(".install-id"));

section("Installer · backup install host");

// The GitHub mirror carries the script only, so it is the backup *install* command and
// never a source host. Pinning the exact address keeps a later edit from quietly
// pointing operators back at the host this one replaced.
const GITHUB_INSTALL_URL =
  "https://raw.githubusercontent.com/uk-mikey/letsstreamit-installer/main/install.sh";
// A Drive file id changes on every upload, so the script names the public folder
// that holds the current install.sh rather than a file it could never match.
const DRIVE_FOLDER_URL = "https://drive.google.com/drive/folders/1UsP1SUdmcH2Sv1mPWFtWKhyvCKuQ9xWr";

const backupInstallLine = /^BACKUP_INSTALL_URL=.*$/m.exec(installer)?.[0];
check(
  "BACKUP_INSTALL_URL is the GitHub mirror",
  installer.includes(`BACKUP_INSTALL_URL="${GITHUB_INSTALL_URL}"`),
  backupInstallLine
);
const backupDriveLine = /^BACKUP_DRIVE_FOLDER=.*$/m.exec(installer)?.[0];
check(
  "BACKUP_DRIVE_FOLDER is the public Google Drive folder",
  installer.includes(`BACKUP_DRIVE_FOLDER="${DRIVE_FOLDER_URL}"`),
  backupDriveLine
);
const headerCommand = `#   curl -fsSL ${GITHUB_INSTALL_URL} | sudo sh`;
const driveHeaderCommand = `#   ${DRIVE_FOLDER_URL}  — download install.sh from here`;
check(
  "the header lists that same command as the backup install",
  installer.includes(headerCommand),
  installer.split("\n").find((line) => line.startsWith("#   curl -fsSL "))
);
const otherHostLines = installer
  .split("\n")
  .filter((line) => /^#\s+curl -fsSL |^#\s+https:\/\/drive\.google\.com\/drive\/folders\//.test(line))
  .filter((line) => /\/install\.sh\b|drive\.google\.com\/drive\/folders\//.test(line))
  .filter((line) => !line.includes("https://onair.letsstreamit.com/"));
check(
  "the header offers the GitHub one-liner and the Google Drive folder, and nothing else",
  otherHostLines.length === 2 &&
    otherHostLines[0] === headerCommand &&
    otherHostLines[1] === driveHeaderCommand,
  otherHostLines
);
const bannerHost = /^.*backup host:.*$/m.exec(installer)?.[0] ?? "";
check(
  "the summary banner prints BACKUP_INSTALL_URL, so operators see that host",
  bannerHost.includes("$BACKUP_INSTALL_URL"),
  bannerHost
);
// The same mirror is the backup *update* command: an operator whose server already
// runs the panel needs that line, not the install one.
check(
  "and prints it as the backup update command, not only as an install",
  /backup host:.*\| sudo sh -s -- update/.test(installer),
  bannerHost
);
// The docs list three hosts, so the banner has to name the Drive copy beside the
// GitHub one; otherwise an operator reads only half the fallbacks the READMEs offer.
const bannerDrive = /^.*drive copy:.*$/m.exec(installer)?.[0] ?? "";
check(
  "the summary banner also points at the Google Drive folder",
  bannerDrive.includes("$BACKUP_DRIVE_FOLDER"),
  bannerDrive
);
check(
  "and both backup lines sit behind the same no-manifest guard",
  /if \[ -z "\$MANIFEST_UPDATE" \]; then\n[\s\S]*?backup host:[\s\S]*?drive copy:[\s\S]*?\nfi/.test(installer),
  installer.split("\n").filter((line) => line.includes("MANIFEST_UPDATE"))
);
// The install commands and source hosts are a fixed, documented set: the primary
// domain for both, the GitHub raw copy for the script, and two hosts for the tarball.
const backupUrlBlock = /^BACKUP_SOURCE_URLS="([\s\S]*?)"$/m.exec(installer)?.[1] ?? "";
const backupUrls = backupUrlBlock
  .split("\n")
  .map((line) => line.trim())
  .filter((line) => line.startsWith("https://"));
check(
  "the installer offers the documented install commands",
  installer.includes('INSTALL_URL="https://onair.letsstreamit.com/install.sh"') &&
    installer.includes(
      'BACKUP_INSTALL_URL="https://raw.githubusercontent.com/uk-mikey/letsstreamit-installer/main/install.sh"'
    ),
  installer.match(/^.*INSTALL_URL=.*$/gm)
);
const defaultSource = /^DEFAULT_SOURCE_URL="([^"]+)"$/m.exec(installer)?.[1] ?? "";
check(
  "the primary source is the GitHub release asset",
  defaultSource.includes("github.com/uk-mikey/letsstreamit-panel/releases/download/") &&
    defaultSource.endsWith(".tar.gz"),
  defaultSource
);
check(
  "and the backups are the panel's own /source and OneDrive",
  backupUrls.length === 2 &&
    backupUrls[0] === "https://onair.letsstreamit.com/source" &&
    backupUrls[1].startsWith("https://1drv.ms/"),
  backupUrls
);
// A Drive upload gets a new file id, so the tarball list cannot name its own
// successor. The public Drive folder (BACKUP_DRIVE_FOLDER, checked above) is the
// manual copy, and install.sh says so where the list is written.

section("Installer · no install path fetches a build older than the release the script ships");

// The backup source host is a mirror and can lag the primary (it served 1.1.1
// while the primary served 1.1.4). Updates used to compare the archive only
// against the installed panel, so a fresh install — nothing installed to
// compare against — took whatever the mirror served. The guard now also
// refuses anything below the release the script itself ships. The versions
// below derive from that constant, so a release bump moves them along. The
// guard itself is lifted out of install.sh and run against real tarballs.
const releaseMatch = /^SCRIPT_RELEASE="([^"]+)"$/m.exec(installer);
const release = releaseMatch?.[1] ?? "";
check(
  "the script states the release it ships, matching package.json",
  release !== "" && release === (pkg.version ?? ""),
  releaseMatch?.[0] ?? "(no SCRIPT_RELEASE line)"
);

const atPart = (i: number): number => {
  const n = Number(release.split(".")[i]);
  return Number.isFinite(n) ? n : 0;
};
const older =
  atPart(2) > 0
    ? `${atPart(0)}.${atPart(1)}.${atPart(2) - 1}`
    : `${atPart(0)}.${Math.max(0, atPart(1) - 1)}.0`;
const muchOlder = `${atPart(0)}.${Math.max(0, atPart(1) - 1)}.0`;
const newer = `${atPart(0)}.${atPart(1) + 1}.0`;
function shellFunction(name: string): string {
  return new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, "m").exec(installer)?.[0] ?? "";
}

const downloadSource = shellFunction("download_source");
check(
  "both the primary and the backup archive pass the version guard",
  (downloadSource.match(/check_archive_version/g) ?? []).length === 2,
  downloadSource.length
);
check("the guard names the downgrade it prevents", /must not go backwards/.test(installer));
check(
  "the floor refusal names the release the script ships",
  /ships .* — installs must not go backwards/.test(installer)
);

const guardDir = fs.mkdtempSync(path.join(os.tmpdir(), "lss-guard-"));
try {
  const guardScript = path.join(guardDir, "guard.sh");
  fs.writeFileSync(
    guardScript,
    [
      "set -eu",
      `SCRIPT_RELEASE="${release}"`,
      "info() { :; }",
      'warn() { printf "WARN %s\\n" "$*" >&2; }',
      shellFunction("json_string"),
      shellFunction("first_dotted"),
      shellFunction("version_newer"),
      shellFunction("archive_version"),
      shellFunction("check_archive_version"),
      'check_archive_version "$ARCHIVE" "test-host"',
      "",
    ].join("\n")
  );

  function archiveFile(version: string): string {
    const dir = fs.mkdtempSync(path.join(guardDir, "tree-"));
    fs.writeFileSync(path.join(dir, "package.json"), `{"name":"letsstreamit","version":"${version}"}\n`);
    const tarPath = path.join(guardDir, `src-${version}.tar.gz`);
    execFileSync("tar", ["-czf", tarPath, "-C", dir, "package.json"]);
    return tarPath;
  }

  function guardCase(
    installed: string | null,
    archive: string,
    dryRun = false
  ): { status: number; stderr: string } {
    const app = fs.mkdtempSync(path.join(guardDir, "app-"));
    if (installed !== null) {
      fs.writeFileSync(path.join(app, "package.json"), `{"name":"letsstreamit","version":"${installed}"}\n`);
    }
    try {
      execFileSync("sh", [guardScript], {
        env: {
          ...process.env,
          APP_DIR: app,
          ARCHIVE: archiveFile(archive),
          DRY_RUN: dryRun ? "1" : "0",
        },
        stdio: "pipe",
        encoding: "utf8",
      });
      return { status: 0, stderr: "" };
    } catch (err) {
      const failure = err as { status?: number; stderr?: string };
      return { status: failure.status ?? 1, stderr: failure.stderr ?? "" };
    }
  }

  const downgrade = guardCase(release, older);
  check(
    `a ${older} archive is refused when ${release} is installed`,
    downgrade.status !== 0 && /must not go backwards/.test(downgrade.stderr),
    downgrade.stderr.trim()
  );
  check("the same version is accepted", guardCase(release, release).status === 0);
  check("an upgrade is accepted", guardCase(older, release).status === 0);
  check(
    `${newer} counts as newer than ${release} (numeric compare, not lexical)`,
    guardCase(release, newer).status === 0
  );
  const freshStale = guardCase(null, older);
  check(
    "a fresh install refuses an archive below the release floor too",
    freshStale.status !== 0 &&
      new RegExp(`ships ${release.replace(/\./g, "\\.")}`).test(freshStale.stderr),
    freshStale.stderr.trim()
  );
  check(
    "a fresh install accepts the release the script ships",
    guardCase(null, release).status === 0
  );
  check("a fresh install accepts a newer release", guardCase(null, newer).status === 0);
  check(
    "the floor wins when the installed panel predates the archive",
    guardCase(muchOlder, older).status !== 0
  );
  check(
    "a dry run still previews the archive it would have refused",
    guardCase(release, older, true).status === 0
  );
} finally {
  fs.rmSync(guardDir, { recursive: true, force: true });
}

section("Installer · the archive is the one the release document pins");

// The version guards compare versions; a host that serves different bytes under
// the right version number passes them. The manifest already carries
// `source.sha256`, so the download path now checks the bytes it got. Both hosts
// go through it, and a feed that pins no digest still installs (a hand-written
// {version} manifest is documented) — but the operator is told.
check(
  "both the primary and the backup archive pass the checksum guard",
  (downloadSource.match(/check_archive_checksum/g) ?? []).length === 2,
  downloadSource.length
);
check(
  "the manifest's sha256 is read and only a 64-hex digest is accepted",
  /MANIFEST_SHA256="\$\(json_nested "\$MANIFEST_FILE" source sha256\)"/.test(installer) &&
    /\*\[!0-9A-Fa-f\]\*\) MANIFEST_SHA256=""/.test(installer),
  installer.split("\n").find((line) => line.includes("source sha256"))
);
check(
  "an explicit SOURCE_URL is not held to the manifest's digest",
  /SOURCE_GIVEN" = "1"\s*\] && return 0/.test(shellFunction("check_archive_checksum")),
  shellFunction("check_archive_checksum").slice(0, 400)
);
check(".data/ is ignored, so the TLS key and hook secrets cannot be staged",
  fs
    .readFileSync(path.join(root, ".gitignore"), "utf8")
    .split("\n")
    .some((line) => line.trim() === "/.data/"),
  "no /.data/ rule in .gitignore"
);

const shaDir = fs.mkdtempSync(path.join(os.tmpdir(), "lss-sha-"));
try {
  const shaScript = path.join(shaDir, "sha.sh");
  fs.writeFileSync(
    shaScript,
    [
      "set -eu",
      "info() { printf 'INFO %s\\n' \"$*\"; }",
      'warn() { printf "WARN %s\\n" "$*" >&2; }',
      shellFunction("file_sha256"),
      shellFunction("check_archive_checksum"),
      'check_archive_checksum "$ARCHIVE" "test-host"',
      "",
    ].join("\n")
  );

  const payload = path.join(shaDir, "release.tar.gz");
  fs.writeFileSync(payload, "pretend this is the release\n");
  const digest = createHash("sha256").update(fs.readFileSync(payload)).digest("hex");

  function shaCase(pin: string, sourceGiven = "0", dryRun = false): { status: number; stderr: string } {
    try {
      execFileSync("sh", [shaScript], {
        env: {
          ...process.env,
          ARCHIVE: payload,
          MANIFEST_SHA256: pin,
          MANIFEST_URL: "https://example.test/api/version",
          SOURCE_GIVEN: sourceGiven,
          DRY_RUN: dryRun ? "1" : "0",
        },
        stdio: "pipe",
        encoding: "utf8",
      });
      return { status: 0, stderr: "" };
    } catch (err) {
      const failure = err as { status?: number; stderr?: string };
      return { status: failure.status ?? 1, stderr: failure.stderr ?? "" };
    }
  }

  check("an archive matching the manifest is accepted", shaCase(digest).status === 0);
  const wrong = digest.replace(/^./, digest[0] === "a" ? "b" : "a");
  const mismatch = shaCase(wrong);
  check(
    "an archive whose bytes differ from the manifest is refused",
    mismatch.status !== 0 && /pins/.test(mismatch.stderr) && mismatch.stderr.includes(digest),
    mismatch.stderr.trim()
  );
  check("a feed with no digest still installs, unverified", shaCase("").status === 0);
  check(
    "an operator's own SOURCE_URL is not refused over the manifest's digest",
    shaCase(wrong, "1").status === 0
  );
  check("a dry run is not blocked by a digest it never downloaded", shaCase(wrong, "0", true).status === 0);
} finally {
  fs.rmSync(shaDir, { recursive: true, force: true });
}

section("Installer · the pinned digest is the archive's");

// The manifest's digest only exists when the panel's version feed answers. With no
// feed, the version string was the whole guard — so `SOURCE_SHA256` pins the release
// archive's bytes. It sits beside `SCRIPT_RELEASE` so a release bump has to carry the
// new digest with it instead of leaving a stale hash behind.
const pinMatch = /^SOURCE_SHA256="\$\{SOURCE_SHA256:-([^}"]*)\}"$/m.exec(installer);
const pin = pinMatch?.[1] ?? "";
const releaseAt = installer.indexOf(`SCRIPT_RELEASE="${release}"`);
const pinAt = pinMatch?.index ?? -1;
const pinLinesApart =
  releaseAt === -1 || pinAt === -1
    ? -1
    : installer.slice(Math.min(releaseAt, pinAt), Math.max(releaseAt, pinAt)).split("\n").length - 1;
check(
  "SOURCE_SHA256 pins a 64-hex digest within a few lines of SCRIPT_RELEASE",
  /^[0-9a-f]{64}$/.test(pin) && pinLinesApart >= 0 && pinLinesApart <= 20,
  { pin: pin.slice(0, 12), linesApart: pinLinesApart }
);

// A pin is only worth anything if it is the digest of the tarball the installer
// downloads. Checked against that archive when it is beside the repo (the machine that
// builds the release), and against the digest published in the installer README when
// the archive is not checked out.
const releaseLine =
  installer.split("\n").find((line) => /\/releases\/download\/[^/]+\/.*\.tar\.gz/.test(line)) ?? "";
const archiveName = /\/releases\/download\/[^/]+\/([^/'"\s]+\.tar\.gz)/.exec(releaseLine)?.[1] ?? "";
const archivePath = archiveName
  ? [".backup-staging", "public", "."]
      .map((dir) => path.join(root, dir, archiveName))
      .find((candidate) => fs.existsSync(candidate))
  : undefined;
const shaOf = (file: string): string =>
  createHash("sha256").update(fs.readFileSync(file)).digest("hex");

let pinEvidence = "no archive and no README";
let pinHolds = false;
if (archivePath) {
  pinEvidence = `${path.relative(root, archivePath)} -> ${shaOf(archivePath).slice(0, 12)}…`;
  pinHolds = shaOf(archivePath) === pin;
} else {
  const readmePath = path.join(root, "letsstreamit-installer", "README.md");
  const readme = fs.existsSync(readmePath) ? fs.readFileSync(readmePath, "utf8") : "";
  const published =
    /\|\s*GitHub release[^|]*\|[^|]*\|\s*yes[^|]*`([0-9a-f]{8})…`/.exec(readme)?.[1] ?? "";
  pinEvidence = `letsstreamit-installer/README.md -> ${published}…`;
  pinHolds = published.length === 8 && pin.startsWith(published);
}
check("SOURCE_SHA256 is the released tarball's sha256", pinHolds, {
  archive: archiveName,
  evidence: pinEvidence,
  pin: pin.slice(0, 12),
});

// Both hosts must pass the byte check, and only after the version and manifest guards
// have had their say, so a refusal names the first thing that actually failed.
const shaCalls = downloadSource.split("\n").filter((line) => line.includes("check_archive_sha"));
check(
  "check_archive_sha runs on the primary download and on every mirror",
  shaCalls.length === 2 &&
    shaCalls.some((line) => /check_archive_sha "\$DEST" "\$SOURCE_URL"/.test(line)) &&
    shaCalls.some((line) => /check_archive_sha "\$DEST" "\$MIRROR"/.test(line)),
  shaCalls.map((line) => line.trim())
);
check(
  "and it follows the manifest checksum on the same archive in both branches",
  /check_archive_checksum "\$DEST" "\$SOURCE_URL"\s*&&\s*\n\s*check_archive_sha "\$DEST" "\$SOURCE_URL"/.test(
    downloadSource
  ) &&
    /check_archive_checksum "\$DEST" "\$MIRROR"\s*&&\s*\n\s*check_archive_sha "\$DEST" "\$MIRROR"/.test(
      downloadSource
    )
);

const pinDir = fs.mkdtempSync(path.join(os.tmpdir(), "lss-pin-"));
try {
  const pinScript = path.join(pinDir, "pin.sh");
  fs.writeFileSync(
    pinScript,
    [
      "set -eu",
      "info() { printf 'INFO %s\\n' \"$*\"; }",
      'warn() { printf "WARN %s\\n" "$*" >&2; }',
      shellFunction("json_string"),
      shellFunction("file_sha256"),
      shellFunction("archive_version"),
      shellFunction("check_archive_sha"),
      'check_archive_sha "$ARCHIVE" "test-host"',
      "",
    ].join("\n")
  );

  const released = path.join(pinDir, "released.tar.gz");
  fs.writeFileSync(released, "pretend this is the release\n");
  const truncated = path.join(pinDir, "truncated.tar.gz");
  fs.writeFileSync(truncated, "pretend this is the releas\n"); // one byte short

  function pinCase(archive: string, pinValue: string): { status: number; out: string; err: string } {
    try {
      const out = execFileSync("sh", [pinScript], {
        env: {
          ...process.env,
          ARCHIVE: archive,
          SCRIPT_RELEASE: release,
          SOURCE_SHA256: pinValue,
          SOURCE_SHA256_GIVEN: "0",
          SOURCE_GIVEN: "0",
          DRY_RUN: "0",
        },
        stdio: "pipe",
        encoding: "utf8",
      });
      return { status: 0, out, err: "" };
    } catch (err) {
      const failure = err as { status?: number; stdout?: string; stderr?: string };
      return { status: failure.status ?? 1, out: failure.stdout ?? "", err: failure.stderr ?? "" };
    }
  }

  const accepted = pinCase(released, shaOf(released));
  check(
    "an archive whose bytes match the pin installs",
    accepted.status === 0 && accepted.out.includes(`source checksum matches the ${release} release`),
    (accepted.out || accepted.err).trim()
  );

  const refused = pinCase(truncated, shaOf(released));
  check(
    "a truncated archive is refused with both digests and the size printed",
    refused.status !== 0 &&
      /refusing the archive from test-host/.test(refused.err) &&
      refused.err.includes(shaOf(released)) &&
      refused.err.includes(shaOf(truncated)) &&
      /nothing was unpacked/.test(refused.err),
    refused.err.trim()
  );
} finally {
  fs.rmSync(pinDir, { recursive: true, force: true });
}

/* ---------------------------------------------------------------------------
 * The shell, executed
 * ------------------------------------------------------------------------ */

section("Installer · build_app, run against a fake npm");

const work = fs.mkdtempSync(path.join(os.tmpdir(), "lss-installer-"));
try {
  const fakeNpm = path.join(work, "npm");
  fs.writeFileSync(
    fakeNpm,
    [
      "#!/bin/sh",
      'printf \'%s\\n\' "$*" >> "$NPM_LOG"',
      'if [ "${1:-}" = "install" ] && [ "${NPM_FAIL_INSTALL:-0}" = "1" ]; then exit 1; fi',
      "exit 0",
      "",
    ].join("\n"),
    { mode: 0o755 }
  );

  const buildAppFile = path.join(work, "build-app.sh");
  fs.writeFileSync(buildAppFile, `${buildApp}\n`);

  const harness = path.join(work, "harness.sh");
  fs.writeFileSync(
    harness,
    [
      "set -u",
      'NPM_BIN="$FAKE_NPM"',
      'APP_DIR="$TEST_APP"',
      "info() { :; }",
      "say() { :; }",
      "warn() { printf 'WARN %s\\n' \"$*\" >&2; }",
      // The installer's run-or-print wrapper: here it runs, so the fake npm
      // records exactly what the real one would have been asked to do.
      'x() { sh -c "$1"; }',
      // Swap management is not what this test is about.
      "ensure_build_memory() { :; }",
      // Memory freeing has its own checks: a case can mark the host as small so
      // the heap-capped build path runs.
      "LOW_MEMORY=0",
      "BUILD_HEAP_MB=768",
      'free_build_memory() { [ -n "${FORCE_LOW:-}" ] && LOW_MEMORY=1; return 0; }',
      // Swap decides the first heap cap: 4 GB of swap allows a bigger heap.
      'host_swap_mb() { printf "%s" "${FORCE_SWAP_MB:-0}"; }',
      'build_failure_kind() { printf "%s" "${FAIL_KIND:-unknown}"; }',
      'print_build_failure() { :; }',
      'pause_panel_for_build() { printf \'pause-panel\\n\' >> "$NPM_LOG"; }',
      'resume_panel_after_build() { printf \'resume-panel\\n\' >> "$NPM_LOG"; }',
      "run_build() { if [ -n \"${1:-}\" ]; then printf 'run-build-heap %s\\n' \"$1\" >> \"$NPM_LOG\"; else printf 'run-build\\n' >> \"$NPM_LOG\"; fi; if [ -n \"${FAIL_HEAP:-}\" ] && [ \"${1:-}\" = \"$FAIL_HEAP\" ]; then FAIL_HEAP=\"\"; return 1; fi; }",
      '. "$BUILD_APP_FILE"',
      "build_app",
      "printf 'STATUS %s\\n' \"$?\"",
      "",
    ].join("\n")
  );

  function runCase(opts: {
    tsx: boolean;
    postcss: boolean;
    typeScript?: boolean;
    failInstall?: boolean;
    low?: boolean;
    failHeap?: string;
    swapMb?: number;
    failKind?: string;
  }): {
    calls: string[];
    status: number;
  } {
    const app = fs.mkdtempSync(path.join(work, "app-"));
    fs.mkdirSync(path.join(app, "node_modules"), { recursive: true });
    if (opts.tsx) fs.mkdirSync(path.join(app, "node_modules", "tsx"));
    if (opts.postcss) {
      fs.mkdirSync(path.join(app, "node_modules", "@tailwindcss", "postcss"), { recursive: true });
    }
    if (opts.typeScript !== false) {
      fs.mkdirSync(path.join(app, "node_modules", "typescript"));
    }
    const log = path.join(app, "npm.log");
    const out = execFileSync("sh", [harness], {
      encoding: "utf8",
      env: {
        ...process.env,
        TEST_APP: app,
        FAKE_NPM: fakeNpm,
        BUILD_APP_FILE: buildAppFile,
        NPM_LOG: log,
        NPM_FAIL_INSTALL: opts.failInstall ? "1" : "0",
        FORCE_LOW: opts.low ? "1" : "",
        FAIL_HEAP: opts.failHeap ?? "",
        FORCE_SWAP_MB: String(opts.swapMb ?? 0),
        FAIL_KIND: opts.failKind ?? "unknown",
      },
    });
    const calls = fs.existsSync(log)
      ? fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean)
      : [];
    const status = Number(/STATUS (\d+)/.exec(out)?.[1] ?? -1);
    return { calls, status };
  }

  // The exact failure from the 1.1.2 update: production install, no devDeps.
  const missing = runCase({ tsx: false, postcss: false });
  check(
    "a host without tsx installs devDependencies first",
    missing.status === 0 &&
      missing.calls[0] === "install --include=dev" &&
      missing.calls.includes("run build"),
    missing
  );

  // A host that already has both must not pay for a second install.
  const present = runCase({ tsx: true, postcss: true });
  check(
    "a host with the toolchain goes straight to the build",
    present.status === 0 &&
      !present.calls.some((call) => call.startsWith("install")) &&
      present.calls.includes("run build"),
    present
  );

  // A server with 2 GB RAM or less: the build runs with a V8 heap cap, so the
  // kernel does not OOM-kill it half way through.
  const small = runCase({ tsx: true, postcss: true, low: true });
  check(
    "a small host caps the build heap",
    small.status === 0 && small.calls.includes("run-build-heap 768"),
    small
  );
  check(
    "and stops the panel for the build, then starts it again",
    small.calls[0] === "pause-panel" &&
      small.calls.indexOf("pause-panel") < small.calls.indexOf("run-build-heap 768") &&
      small.calls.indexOf("run-build-heap 768") < small.calls.indexOf("resume-panel"),
    small
  );

  // A build that dies at 768 MB must be retried once at 640 MB, and the panel
  // must still come back when the second build is what fails.
  const retried = runCase({ tsx: true, postcss: true, low: true, failHeap: "768" });
  check(
    "a failed heap-capped build retries at 640 MB",
    retried.status === 0 &&
      retried.calls.includes("run-build-heap 640") &&
      retried.calls.indexOf("run-build-heap 640") > retried.calls.indexOf("run-build-heap 768") &&
      retried.calls[retried.calls.length - 1] === "resume-panel",
    retried
  );

  // With 4 GB of swap the first heap cap is larger: capping a build that has
  // swap at 768 MB can make V8 stop while the machine still has room.
  const swapHost = runCase({ tsx: true, postcss: true, low: true, swapMb: 4096 });
  check(
    "a small host with 4 GB of swap gets a 1024 MB heap cap",
    swapHost.status === 0 && swapHost.calls.includes("run-build-heap 1024"),
    swapHost
  );

  // A V8 heap-limit failure (not a kernel kill) gets a bigger retry when swap
  // can back it, instead of the smaller 640 MB cap.
  const heapRetry = runCase({
    tsx: true,
    postcss: true,
    low: true,
    swapMb: 4096,
    failHeap: "1024",
    failKind: "heap",
  });
  check(
    "a heap-limit failure retries larger when swap allows it",
    heapRetry.status === 0 &&
      heapRetry.calls.includes("run-build-heap 1280") &&
      heapRetry.calls.indexOf("run-build-heap 1280") > heapRetry.calls.indexOf("run-build-heap 1024"),
    heapRetry
  );

  const heapNoSwap = runCase({
    tsx: true,
    postcss: true,
    low: true,
    failHeap: "768",
    failKind: "heap",
  });
  check(
    "a heap-limit failure without swap still retries at 640 MB",
    heapNoSwap.status === 0 && heapNoSwap.calls.includes("run-build-heap 640"),
    heapNoSwap
  );

  // The type check needs its own compiler package, not only tsx and the
  // Tailwind plugin.
  const noTypeScript = runCase({ tsx: true, postcss: true, typeScript: false });
  check(
    "a host missing only TypeScript still installs devDependencies",
    noTypeScript.status === 0 &&
      noTypeScript.calls[0] === "install --include=dev" &&
      noTypeScript.calls.includes("run build"),
    noTypeScript
  );

  // The older guard: only the Tailwind plugin was checked before 1.1.2.
  const tailwindOnly = runCase({ tsx: true, postcss: false });
  check(
    "a host missing only the Tailwind plugin still installs devDependencies",
    tailwindOnly.status === 0 &&
      tailwindOnly.calls[0] === "install --include=dev" &&
      tailwindOnly.calls.includes("run build"),
    tailwindOnly
  );

  // If installing the toolchain fails, do not attempt a build that cannot work.
  const failedInstall = runCase({ tsx: false, postcss: false, failInstall: true });
  check(
    "a failed toolchain install fails before the build",
    failedInstall.status === 1 && !failedInstall.calls.includes("run build"),
    failedInstall
  );
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}

/* ---------------------------------------------------------------------------
 * SRS: both install flows, and extracting its .zip without unzip
 * ------------------------------------------------------------------------ */

section("Installer · SRS provisioning on install and update");

const installSrs = /^install_srs\(\) \{[\s\S]*?^\}/m.exec(installer)?.[0];
const ensureUnzip = /^ensure_unzip\(\) \{[\s\S]*?^\}/m.exec(installer)?.[0];
check("public/install.sh has install_srs() and ensure_unzip()", Boolean(installSrs && ensureUnzip));

// The update branch is the first top-level `fi` after its `if`; the install flow
// follows it. Both have to run the same provisioner, not only the fresh path.
const updateStart = installer.indexOf('if [ "$MODE" = "update" ]; then');
const updateEnd = updateStart === -1 ? -1 : installer.indexOf("\nfi\n", updateStart);
const updateFlow = updateStart !== -1 && updateEnd !== -1 ? installer.slice(updateStart, updateEnd) : "";
const installFlow = updateEnd === -1 ? "" : installer.slice(updateEnd);
check("the update flow calls install_srs", /^  install_srs$/m.test(updateFlow));
check("the fresh-install flow calls install_srs", /^install_srs$/m.test(installFlow));
check("the update flow calls install_red5_free", /^  install_red5_free$/m.test(updateFlow));
check("the fresh-install flow calls install_red5_free", /^install_red5_free$/m.test(installFlow));
check(
  "update refuses to run without root, so an engine write cannot fail silently",
  /root privileges required to update/.test(updateFlow),
  updateFlow.split("\n").find((line) => line.includes("root privileges"))
);

if (installSrs && ensureUnzip) {
  section("Installer · SRS archive, run with and without unzip");

  const which = (tool: string): string | undefined => {
    try {
      const found = execFileSync("sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).trim();
      return found || undefined;
    } catch {
      return undefined;
    }
  };
  const shPath = which("sh") ?? "/bin/sh";
  const srsWork = fs.mkdtempSync(path.join(os.tmpdir(), "lss-srs-"));

  try {
    const functionsFile = path.join(srsWork, "srs-functions.sh");
    fs.writeFileSync(functionsFile, `${ensureUnzip}\n\n${installSrs}\n`);

    const fakeCurl = [
      "#!/bin/sh",
      'printf \'%s\\n\' "$*" >> "$CURL_LOG"',
      'out=""',
      'while [ $# -gt 0 ]; do',
      '  case "$1" in',
      '    -o) out="$2"; shift 2 ;;',
      '    *) shift ;;',
      "  esac",
      "done",
      'printf \'zip-bytes\\n\' > "$out"',
      "",
    ].join("\n");
    const unpackInto = (destination: string) =>
      [
        `mkdir -p "${destination}/archive/usr/local/srs/objs"`,
        `printf '#!/bin/sh\\n' > "${destination}/archive/usr/local/srs/objs/srs"`,
        `chmod +x "${destination}/archive/usr/local/srs/objs/srs"`,
      ].join("\n");
    const fakeUnzip = [
      "#!/bin/sh",
      'printf \'%s\\n\' "$*" >> "$UNZIP_LOG"',
      'dir=""',
      'while [ $# -gt 0 ]; do',
      '  case "$1" in',
      '    -d) dir="$2"; shift 2 ;;',
      '    *) shift ;;',
      "  esac",
      "done",
      unpackInto("$dir"),
      "",
    ].join("\n");
    const fakePython = [
      "#!/bin/sh",
      'printf \'%s\\n\' "$*" >> "$PY_LOG"',
      'for dest in "$@"; do :; done',
      unpackInto("$dest"),
      "",
    ].join("\n");

    // A curated PATH is what makes "unzip is absent" deterministic: it has only
    // the shell and the utilities install_srs itself uses, never the host's own
    // unzip or python3.
    const binDir = (name: string): string => {
      const dir = path.join(srsWork, `bin-${name}`);
      fs.mkdirSync(dir);
      for (const tool of ["sh", "dirname", "mktemp", "find", "head", "rm", "mkdir", "install", "chmod"]) {
        const real = which(tool);
        if (real) fs.symlinkSync(real, path.join(dir, tool));
      }
      return dir;
    };
    const put = (dir: string, name: string, body: string) =>
      fs.writeFileSync(path.join(dir, name), body, { mode: 0o755 });
    const readLog = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "");
    const installed = (file: string) =>
      fs.existsSync(file) && (fs.statSync(file).mode & 0o111) !== 0;

    const runner = path.join(srsWork, "run-srs.sh");
    fs.writeFileSync(
      runner,
      [
        "set -u",
        '. "$SRS_FUNCTIONS"',
        "say() { :; }",
        'info() { printf \'INFO %s\\n\' "$*"; }',
        'warn() { printf \'WARN %s\\n\' "$*" >&2; }',
        // A package-manager install that fails is how a minimal host keeps no
        // unzip, so the python3 fallback is the path under test.
        'xb() { printf \'XB %s\\n\' "$*" >> "$XB_LOG"; return 1; }',
        'x() { sh -c "$1"; }',
        'SUDO=""',
        'PM="apt-get"',
        "DRY_RUN=0",
        'ARCH="x86_64"',
        'SRS_VERSION="6.0-r3"',
        'SRS_BIN="$SRS_BIN_PATH"',
        "install_srs 2>&1",
        "printf 'STATUS %s\\n' \"$?\"",
        "",
      ].join("\n")
    );

    const runCase = (
      dir: string,
      srsBin: string,
      logs: { curl: string; unzip: string; py: string; xb: string }
    ): string =>
      execFileSync(shPath, [runner], {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: dir,
          SRS_FUNCTIONS: functionsFile,
          SRS_BIN_PATH: srsBin,
          CURL_LOG: logs.curl,
          UNZIP_LOG: logs.unzip,
          PY_LOG: logs.py,
          XB_LOG: logs.xb,
        },
      });

    const withUnzip = binDir("unzip");
    put(withUnzip, "curl", fakeCurl);
    put(withUnzip, "unzip", fakeUnzip);
    const caseUnzip = path.join(srsWork, "case-unzip");
    fs.mkdirSync(caseUnzip);
    const unzipBin = path.join(caseUnzip, "bin", "srs");
    const unzipLogs = {
      curl: path.join(caseUnzip, "curl.log"),
      unzip: path.join(caseUnzip, "unzip.log"),
      py: path.join(caseUnzip, "py.log"),
      xb: path.join(caseUnzip, "xb.log"),
    };
    const withUnzipOut = runCase(withUnzip, unzipBin, unzipLogs);
    check(
      "with unzip present, SRS is unpacked and its binary installed",
      /STATUS 0/.test(withUnzipOut) &&
        installed(unzipBin) &&
        readLog(unzipLogs.unzip).includes("-d") &&
        readLog(unzipLogs.py) === "",
      withUnzipOut
    );

    const withPython = binDir("python3");
    put(withPython, "curl", fakeCurl);
    put(withPython, "python3", fakePython);
    const casePython = path.join(srsWork, "case-python3");
    fs.mkdirSync(casePython);
    const pythonBin = path.join(casePython, "bin", "srs");
    const pythonLogs = {
      curl: path.join(casePython, "curl.log"),
      unzip: path.join(casePython, "unzip.log"),
      py: path.join(casePython, "py.log"),
      xb: path.join(casePython, "xb.log"),
    };
    const withPythonOut = runCase(withPython, pythonBin, pythonLogs);
    check(
      "without unzip, SRS still installs through python3",
      /STATUS 0/.test(withPythonOut) &&
        installed(pythonBin) &&
        readLog(pythonLogs.py).includes("-m zipfile -e") &&
        readLog(pythonLogs.unzip) === "",
      withPythonOut
    );
    check(
      "the unzip-less path first asks the package manager for unzip",
      readLog(pythonLogs.xb).includes("install -y unzip"),
      readLog(pythonLogs.xb)
    );

    const withNeither = binDir("none");
    put(withNeither, "curl", fakeCurl);
    const caseNeither = path.join(srsWork, "case-none");
    fs.mkdirSync(caseNeither);
    const neitherBin = path.join(caseNeither, "bin", "srs");
    const neitherLogs = {
      curl: path.join(caseNeither, "curl.log"),
      unzip: path.join(caseNeither, "unzip.log"),
      py: path.join(caseNeither, "py.log"),
      xb: path.join(caseNeither, "xb.log"),
    };
    const withNeitherOut = runCase(withNeither, neitherBin, neitherLogs);
    check(
      "without unzip or python3, SRS is skipped with a warning instead of failing",
      /STATUS 0/.test(withNeitherOut) &&
        !fs.existsSync(neitherBin) &&
        withNeitherOut.includes("neither unzip nor python3"),
      withNeitherOut
    );
  } finally {
    fs.rmSync(srsWork, { recursive: true, force: true });
  }
}

/* ---------------------------------------------------------------------------
 * Red5 Free: the official 2.0.53 layout, and a copy that cannot be written
 * ------------------------------------------------------------------------ */

section("Installer · Red5 Free provisioning on install and update");

const installRed5Free = /^install_red5_free\(\) \{[\s\S]*?^}/m.exec(installer)?.[0];
const red5FreeInstalled = /^red5_free_installed\(\) \{[\s\S]*?^}/m.exec(installer)?.[0];
const ensureJava21 = /^ensure_java_21\(\) \{[\s\S]*?^}/m.exec(installer)?.[0];
const ensureTar = /^ensure_tar\(\) \{[\s\S]*?^}/m.exec(installer)?.[0];
check(
  "public/install.sh has install_red5_free(), red5_free_installed(), ensure_java_21() and ensure_tar()",
  Boolean(installRed5Free && red5FreeInstalled && ensureJava21 && ensureTar)
);

if (installRed5Free && red5FreeInstalled && ensureJava21 && ensureTar) {
  const red5Work = fs.mkdtempSync(path.join(os.tmpdir(), "lss-red5-"));

  try {
    const functionsFile = path.join(red5Work, "red5-functions.sh");
    fs.writeFileSync(
      functionsFile,
      `${ensureJava21}\n\n${red5FreeInstalled}\n\n${installRed5Free}\n\n${ensureTar}\n`
    );

    // The official release extracts to red5-server/ with its red5.sh launcher,
    // conf/red5.properties and the stock webapps/live application.
    const tree = path.join(red5Work, "tree", "red5-server");
    fs.mkdirSync(path.join(tree, "conf"), { recursive: true });
    fs.mkdirSync(path.join(tree, "webapps", "live"), { recursive: true });
    fs.writeFileSync(path.join(tree, "red5.sh"), "#!/bin/sh\n", { mode: 0o755 });
    fs.writeFileSync(path.join(tree, "conf", "red5.properties"), "");
    const archive = path.join(red5Work, "red5-free.tar.gz");
    execFileSync("tar", ["-czf", archive, "-C", path.join(red5Work, "tree"), "red5-server"]);

    const bin = path.join(red5Work, "bin");
    fs.mkdirSync(bin);
    fs.writeFileSync(
      path.join(bin, "curl"),
      [
        "#!/bin/sh",
        'out=""',
        "while [ $# -gt 0 ]; do",
        '  case "$1" in',
        '    -o) out="$2"; shift 2 ;;',
        "    *) shift ;;",
        "  esac",
        "done",
        'cp "$RED5_ARCHIVE" "$out"',
        "",
      ].join("\n"),
      { mode: 0o755 }
    );

    const runner = path.join(red5Work, "run-red5.sh");
    fs.writeFileSync(
      runner,
      [
        "set -u",
        '. "$RED5_FUNCTIONS"',
        "say() { :; }",
        'info() { printf \'INFO %s\\n\' "$*"; }',
        'warn() { printf \'WARN %s\\n\' "$*" >&2; }',
        // X_FAIL=1 is the non-root case: every privileged write fails.
        'x() { if [ "${X_FAIL:-0}" = "1" ]; then return 1; fi; sh -c "$*"; }',
        'xb() { x "$*" || warn "optional step failed: $*"; }',
        'SUDO=""',
        "PM=none",
        "DRY_RUN=0",
        'RED5_FREE_VERSION="2.0.53"',
        'RED5_FREE_HOME="$RED5_HOME_PATH"',
        'RED5_FREE_ARCHIVE_URL="file://$RED5_ARCHIVE"',
        "install_red5_free 2>&1",
        "red5_free_installed && printf 'RESULT installed\\n' || printf 'RESULT missing\\n'",
        "",
      ].join("\n")
    );

    const runRed5 = (home: string, xFail: boolean): string => {
      fs.mkdirSync(home, { recursive: true });
      return execFileSync("/bin/sh", [runner], {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH ?? ""}`,
          RED5_FUNCTIONS: functionsFile,
          RED5_HOME_PATH: home,
          RED5_ARCHIVE: archive,
          X_FAIL: xFail ? "1" : "0",
        },
      });
    };

    const okHome = path.join(red5Work, "case-ok", "red5");
    const okOut = runRed5(okHome, false);
    check(
      "the official Red5 Free tree installs its launcher, config and live webapp",
      /RESULT installed/.test(okOut) &&
        fs.existsSync(path.join(okHome, "red5.sh")) &&
        (fs.statSync(path.join(okHome, "red5.sh")).mode & 0o111) !== 0 &&
        fs.existsSync(path.join(okHome, "conf", "red5.properties")) &&
        fs.existsSync(path.join(okHome, "webapps", "live")),
      okOut
    );

    const failHome = path.join(red5Work, "case-fail", "red5");
    const failOut = runRed5(failHome, true);
    check(
      "a Red5 Free copy that cannot be written is reported, never called installed",
      /RESULT missing/.test(failOut) &&
        /could not install Red5 Free/.test(failOut) &&
        !/installed Red5 Free \(/.test(failOut),
      failOut
    );
  } finally {
    fs.rmSync(red5Work, { recursive: true, force: true });
  }
}

section("Installer · hostile environment values are rejected before use");

const validationDir = fs.mkdtempSync(path.join(os.tmpdir(), "lss-validate-"));
try {
  const runInstallerWith = (env: Record<string, string>) => {
    const result = spawnSync("sh", [path.join(root, "public", "install.sh"), "logs"], {
      env: { ...process.env, APP_DIR: path.join(validationDir, "app"), DRY_RUN: "1", ...env },
      encoding: "utf8",
      timeout: 5000,
    });
    return { status: result.status, stderr: result.stderr ?? "" };
  };
  const pwn = path.join(validationDir, "pwned");

  const badDomain = runInstallerWith({ DOMAIN: `evil.example; touch ${pwn}` });
  check(
    "a DOMAIN with shell syntax is refused before the proxy config is built",
    badDomain.status !== 0 && /DOMAIN must be a plain hostname/.test(badDomain.stderr) && !fs.existsSync(pwn),
    badDomain
  );
  const badSource = runInstallerWith({ SOURCE_URL: "http://evil.example/source.tar.gz" });
  check(
    "a plain-http SOURCE_URL is refused",
    badSource.status !== 0 && /SOURCE_URL must be an https/.test(badSource.stderr),
    badSource
  );
  const badManifest = runInstallerWith({ MANIFEST_URL: "http://evil.example/hosted.manifest.json" });
  check(
    "a plain-http MANIFEST_URL is refused",
    badManifest.status !== 0 && /MANIFEST_URL must be an https/.test(badManifest.stderr),
    badManifest
  );
  const badPort = runInstallerWith({ PANEL_PORT: `3000; touch ${pwn}` });
  check(
    "a PANEL_PORT with shell syntax is refused",
    badPort.status !== 0 && /PANEL_PORT must be a port number/.test(badPort.stderr) && !fs.existsSync(pwn),
    badPort
  );
  const badSmtp = runInstallerWith({ SMTP_HOST: "smtp.example.com\nNODE_OPTIONS=--require /tmp/x" });
  check(
    "an SMTP value with a newline cannot inject another .env.local line",
    badSmtp.status !== 0 && /SMTP_HOST contains control characters/.test(badSmtp.stderr),
    badSmtp
  );
  const badArchive = runInstallerWith({ RED5_FREE_ARCHIVE_URL: `https://evil.example/x; touch ${pwn}` });
  check(
    "an archive URL with shell syntax is refused",
    badArchive.status !== 0 && /RED5_FREE_ARCHIVE_URL must be an https/.test(badArchive.stderr),
    badArchive
  );
} finally {
  fs.rmSync(validationDir, { recursive: true, force: true });
}

console.log(`\n${checks} checks · ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
process.exit(failures === 0 ? 0 : 1);
