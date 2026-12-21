#!/usr/bin/env tsx
/**
 * Checks for the update card in Admin → Server settings, and for the changelog
 * feed the project's site reads.
 *
 *   npx tsx scripts/verify-update.ts
 *
 * Two halves, two reasons:
 *
 *  - `src/lib/changelog.ts` turns "what this panel knows about releases" into the
 *    document letsstreamit.com/changelog renders, so the merge has to be right
 *    even when a document is half-written, when the panel is older than the feed,
 *    and when the feed cannot be read at all.
 *  - `src/lib/panel-update.ts` starts the installer in the background and leaves
 *    its result on disk for the panel to read after the restart. What matters is
 *    not the spawning but the state machine around it: an update that is
 *    running, one that finished, one that failed, one that was killed — and that
 *    the command is the installer, never a line out of a feed taken as shell
 *    text.
 *
 * The state machine is driven against a temporary directory and an injected
 * runner, so no installer runs and nothing under /var/lib is touched.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildChangelogFeed, CHANGELOG_LIMIT, changelogEntries } from "../src/lib/changelog";
import {
  BACKUP_UPDATE_SCRIPTS,
  DEFAULT_DATA_DIR,
  DEFAULT_UPDATE_SCRIPT,
  defaultDataDir,
  installScriptFrom,
  manualUpdateScript,
  startUpdate,
  updateBackupScripts,
  updateCommandLine,
  updateGuard,
  updateLogPath,
  updateLogTail,
  updateRun,
} from "../src/lib/panel-update";
import { APP_VERSION } from "../src/lib/version";

let checks = 0;
let failures = 0;

function check(name: string, ok: boolean, detail?: unknown) {
  checks += 1;
  if (ok) console.log(`  PASS  ${name}`);
  else {
    failures += 1;
    console.error(`  FAIL  ${name}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
  }
}

function section(title: string) {
  console.log(`\n${title}`);
}

const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), "utf8");

// ---------------------------------------------------------------------------
section("Changelog feed · what the site reads");
// ---------------------------------------------------------------------------

const bare = buildChangelogFeed({ currentVersion: "1.1.0" });
check(
  "a panel that has never read a feed still describes the release it runs",
  bare.count === 1 && bare.entries[0].version === "1.1.0" && bare.entries[0].notes.length > 0,
  bare
);
check("and the feed is named after the product, not the host", bare.name === "LetsStreamIt", bare.name);

const history = [
  { version: "1.0.8", notes: "oldest", publishedAt: "2025-11-01T00:00:00Z" },
  { version: "1.2.0", notes: "middle", publishedAt: "2026-02-01T00:00:00Z" },
  { version: "1.1.0", notes: "newer", publishedAt: "2026-01-01T00:00:00Z" },
];
const sorted = buildChangelogFeed({ currentVersion: "1.0.8", history });
check(
  "the history a release document carries is published newest first",
  sorted.entries.map((entry) => entry.version).join(",") === "1.2.0,1.1.0,1.0.8",
  sorted.entries.map((entry) => entry.version)
);
check(
  "and the newest release date is the feed's updatedAt",
  sorted.updatedAt === "2026-02-01T00:00:00.000Z",
  sorted.updatedAt
);

const announced = buildChangelogFeed({
  currentVersion: "1.1.0",
  latest: {
    version: "1.2.0",
    notes: "What 1.2.0 changes.",
    publishedAt: "2026-02-01T00:00:00Z",
    url: "https://letsstreamit.com/changelog#1.2.0",
  },
  // Only the running release's entry is in the history here, so 1.2.0's notes
  // can only come from the announcement.
  history: [history[2]],
});
check(
  "a release the panel has not installed yet is on the feed, above the running one",
  announced.entries[0].version === "1.2.0" && announced.entries.some((entry) => entry.version === "1.1.0"),
  announced.entries.map((entry) => entry.version)
);
check(
  "the announcement's notes are used when the document has none",
  announced.entries[0].notes === "What 1.2.0 changes.",
  announced.entries[0]
);
const duplicated = changelogEntries({
  currentVersion: "1.1.0",
  latest: { version: "1.2.0", notes: "manifest wording", publishedAt: null, url: null },
  history: [history[1]],
});
check(
  "one entry per version — an announcement never duplicates the history",
  duplicated.filter((entry) => entry.version === "1.2.0").length === 1,
  duplicated
);
check(
  "but a note the document wrote wins over the announcement",
  changelogEntries({
    currentVersion: "1.1.0",
    latest: { version: "1.2.0", notes: "manifest wording", publishedAt: null, url: null },
    history: [{ version: "1.2.0", notes: "written by the release" }],
  })[0].notes === "written by the release"
);

const messy = changelogEntries({
  currentVersion: "1.1.0",
  history: [
    null,
    { notes: "no version" },
    { version: "" },
    { version: "1.0.9", notes: "kept" },
    { version: "not a version", notes: "dropped" },
    { version: "1.0.10", notes: " " },
  ],
});
check(
  "a half-written history entry is dropped, not published",
  messy.map((entry) => entry.version).sort().join(",") === "1.0.10,1.0.9,1.1.0",
  messy.map((entry) => entry.version)
);
check(
  "a historical release with no note is kept blank rather than given an invented one",
  messy.find((entry) => entry.version === "1.0.10")?.notes === "",
  messy.find((entry) => entry.version === "1.0.10")
);

// The running build here is this build, not a literal: the check below asks for
// APP_VERSION in the feed, and a hard-coded version would only pass while the
// panel's own version happened to equal it.
const runningNotes = changelogEntries({
  currentVersion: APP_VERSION,
  history: [{ version: APP_VERSION, notes: "" }],
});
check(
  "the running build is always described, even when the history is behind it",
  runningNotes.some((entry) => entry.version === APP_VERSION && entry.notes.length > 0),
  runningNotes
);

const capped = buildChangelogFeed({
  currentVersion: "9.9.9",
  history: Array.from({ length: 150 }, (_, index) => ({ version: `1.0.${index}`, notes: `n${index}` })),
});
check(`the feed is capped at ${CHANGELOG_LIMIT} releases`, capped.entries.length === CHANGELOG_LIMIT, capped.entries.length);

// ---------------------------------------------------------------------------
section("Changelog feed · wired to what the site needs");
// ---------------------------------------------------------------------------

const changelogRoute = read("src/app/api/changelog/route.ts");
check("the feed is served at its own route", /export async function GET/.test(changelogRoute) && /buildChangelogFeed/.test(changelogRoute));
check(
  "and it is readable from another origin (the site is a different host)",
  /access-control-allow-origin": "\*"/.test(changelogRoute),
  changelogRoute
);
check("and it is cached briefly rather than per-request", /max-age=300/.test(changelogRoute));
check(
  "the feed takes its history from the release document, not from a second hand-kept list",
  /detail\?\.extra\?\.changelog/.test(changelogRoute),
  changelogRoute
);

// ---------------------------------------------------------------------------
section("Update · the command is the installer, never the feed's text");
// ---------------------------------------------------------------------------

const PRIMARY_INSTALL_URL = "https://onair.letsstreamit.com/install.sh";
check(
  "the documented update line yields its installer URL",
  installScriptFrom(`curl -fsSL ${PRIMARY_INSTALL_URL} | sh -s -- update`) === PRIMARY_INSTALL_URL
);
check(
  "and the default installer is the onair copy",
  DEFAULT_UPDATE_SCRIPT === PRIMARY_INSTALL_URL,
  DEFAULT_UPDATE_SCRIPT
);
check(
  "a self-hoster's own https installer is honoured",
  installScriptFrom("curl -fsSL https://radio.example.com/install.sh | sh -s -- update") ===
    "https://radio.example.com/install.sh"
);
check(
  "an http installer is refused because the updater runs as root",
  installScriptFrom("curl -fsSL http://radio.example.com/install.sh | sh -s -- update") === DEFAULT_UPDATE_SCRIPT
);
check(
  "an installer URL with embedded credentials is refused",
  installScriptFrom("curl -fsSL https://user:pass@radio.example.com/install.sh | sh -s -- update") === DEFAULT_UPDATE_SCRIPT
);
for (const [label, line] of [
  ["a second command appended", "curl -fsSL https://x.example/install.sh | sh -s -- update; rm -rf /var/lib"],
  ["the uninstall line", "curl -fsSL https://x.example/install.sh | sh -s -- uninstall"],
  ["a non-http scheme", "curl -fsSL javascript:alert(1) | sh -s -- update"],
  ["a shell expansion", "curl -fsSL $(reboot) | sh -s -- update"],
  ["nothing at all", ""],
] as const) {
  check(`refused: ${label}`, installScriptFrom(line) === DEFAULT_UPDATE_SCRIPT, line);
}
const command = updateCommandLine();
check(
  "the command line downloads, checks and runs the installer, and records its exit status",
  command.includes('try_installer "$LST_UPDATE_SCRIPT"') &&
    command.includes('sh "$TMP" update') &&
    command.includes('printf "%s\\n" "$?" > "$LST_UPDATE_EXIT"') &&
    command.includes("grep -q '^#!/bin/sh'") &&
    command.includes("grep -q '^SCRIPT_RELEASE='"),
  command
);
check(
  "the updater keeps its log and status files private, and downloads only over https",
  /umask 077/.test(command) && command.includes("--proto '=https' --proto-redir '=https' --tlsv1.2 -fsSL"),
  command
);
check(
  "the updater tries its primary installer first, then the backup list",
  command.indexOf('if try_installer "$LST_UPDATE_SCRIPT"; then') >= 0 &&
    command.indexOf("for BACKUP_SCRIPT in $LST_UPDATE_BACKUPS") >
      command.indexOf('if try_installer "$LST_UPDATE_SCRIPT"; then'),
  command
);
check(
  "and OneDrive backups use a browser user agent and a cookie jar",
  command.includes("*://1drv.ms/*|*://onedrive.live.com/*") &&
    command.includes('-A "$ONEDRIVE_UA" -c "$JAR" -b "$JAR"'),
  command
);
check(
  "the one-click updater lists the GitHub, Google Drive and OneDrive backups in order",
  [...BACKUP_UPDATE_SCRIPTS].join(",") ===
    [
      "https://raw.githubusercontent.com/uk-mikey/letsstreamit-installer/main/install.sh",
      "https://drive.usercontent.google.com/download?id=1aCDu6SNNMICDVpPwFfzw_RgqTSLSvkgq&export=download&confirm=t",
      "https://1drv.ms/u/c/a465a359eb6dceb4/IQBWOrpabVHJQpwbEe-J9YxwAVgbOTrPXqIeepRskqLVb-E?download=1",
    ].join(","),
  BACKUP_UPDATE_SCRIPTS
);
check(
  "backups are used only when the primary installer is the onair copy",
  JSON.stringify(updateBackupScripts(PRIMARY_INSTALL_URL)) === JSON.stringify([...BACKUP_UPDATE_SCRIPTS]) &&
    updateBackupScripts("https://radio.example.com/install.sh").length === 0
);
check(
  "the manual command uses the panel's update.sh for the onair installer",
  manualUpdateScript(`curl -fsSL ${PRIMARY_INSTALL_URL} | sh -s -- update`, "https://panel.example.com") ===
    "https://panel.example.com/update.sh" &&
    manualUpdateScript(null, "https://panel.example.com/") === "https://panel.example.com/update.sh"
);
check(
  "a custom installer's manual command uses that installer alone",
  manualUpdateScript("curl -fsSL https://radio.example.com/install.sh | sh -s -- update", "https://panel.example.com") ===
    "https://radio.example.com/install.sh"
);
check(
  "and neither the URL nor the log path is interpolated into the shell text",
  !/(?:https?:\/\/|\/var\/lib)/.test(command),
  command
);
check(
  "the updater's files sit in the directory this install really uses",
  defaultDataDir() === (fs.existsSync(DEFAULT_DATA_DIR) ? DEFAULT_DATA_DIR : path.join(process.cwd(), ".data", "letsstreamit")),
  defaultDataDir()
);

// Run the real command against stub curl and a stub installer: the download
// checks, fallback order, OneDrive headers, log and exit-status write are the
// ones production uses, while nothing touches the network.
if (process.platform !== "win32") {
  const shellDir = fs.mkdtempSync(path.join(os.tmpdir(), "lss-update-shell-"));
  try {
    const binDir = path.join(shellDir, "bin");
    fs.mkdirSync(binDir);
    const fakeInstaller = path.join(shellDir, "fake-install.sh");
    fs.writeFileSync(
      fakeInstaller,
      '#!/bin/sh\nSCRIPT_RELEASE="1.1.12"\nprintf "%s\\n" "$*" > "$RUN_LOG"\necho "stub installer"\necho "mode: $*"\nexit "${FAKE_INSTALLER_EXIT:-0}"\n',
      { mode: 0o755 }
    );
    fs.writeFileSync(
      path.join(binDir, "curl"),
      `#!/bin/sh
out=""
url=""
ua=0
cookie=0
while [ $# -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift 2 ;;
    -A) ua=1; shift 2 ;;
    -c|-b) cookie=1; shift 2 ;;
    --proto|--proto-redir) shift 2 ;;
    https://*) url="$1"; shift ;;
    *) shift ;;
  esac
done
printf '%s\\t%s\\t%s\\n' "$url" "$ua" "$cookie" >> "$CURL_LOG"
case "$FAIL_MODE" in
  primary) case "$url" in https://onair.letsstreamit.com/*) exit 22 ;; esac ;;
  github) case "$url" in https://onair.letsstreamit.com/*|https://raw.githubusercontent.com/*) exit 22 ;; esac ;;
  drive) case "$url" in https://onair.letsstreamit.com/*|https://raw.githubusercontent.com/*|https://drive.usercontent.google.com/*) exit 22 ;; esac ;;
  all) exit 22 ;;
  html) case "$url" in https://onair.letsstreamit.com/*) printf '<!DOCTYPE html>\\n<html>blocked</html>\\n' > "$out"; exit 0 ;; esac ;;
esac
cp "$FAKE_INSTALLER" "$out"
`,
      { mode: 0o755 }
    );

    function runPanelUpdater(
      mode: string,
      extraEnv: Record<string, string> = {}
    ): {
      status: number | null;
      calls: { url: string; ua: boolean; cookie: boolean }[];
      ran: string;
      exitFile: string;
      output: string;
      logMode: number;
    } {
      const runDir = fs.mkdtempSync(path.join(shellDir, `${mode}-`));
      const curlLog = path.join(runDir, "curl.log");
      const runLog = path.join(runDir, "run.log");
      const log = path.join(runDir, "update.log");
      const exit = path.join(runDir, "update.exit");
      const result = spawnSync("sh", ["-c", updateCommandLine()], {
        env: {
          ...process.env,
          PATH: `${binDir}:${process.env.PATH ?? ""}`,
          TMPDIR: runDir,
          CURL_LOG: curlLog,
          RUN_LOG: runLog,
          FAIL_MODE: mode,
          FAKE_INSTALLER: fakeInstaller,
          LST_UPDATE_SCRIPT: PRIMARY_INSTALL_URL,
          LST_UPDATE_BACKUPS: BACKUP_UPDATE_SCRIPTS.join("\n"),
          LST_UPDATE_LOG: log,
          LST_UPDATE_EXIT: exit,
          ...extraEnv,
        },
        encoding: "utf8",
      });
      const calls = fs.existsSync(curlLog)
        ? fs
            .readFileSync(curlLog, "utf8")
            .trim()
            .split("\n")
            .filter(Boolean)
            .map((line) => {
              const [url, ua, cookie] = line.split("\t");
              return { url, ua: ua === "1", cookie: cookie === "1" };
            })
        : [];
      return {
        status: result.status,
        calls,
        ran: fs.existsSync(runLog) ? fs.readFileSync(runLog, "utf8").trim() : "",
        exitFile: fs.existsSync(exit) ? fs.readFileSync(exit, "utf8").trim() : "",
        output: fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "",
        logMode: fs.existsSync(log) ? fs.statSync(log).mode & 0o777 : -1,
      };
    }

    const expected = [PRIMARY_INSTALL_URL, ...BACKUP_UPDATE_SCRIPTS];

    const primaryOk = runPanelUpdater("none", { FAKE_INSTALLER_EXIT: "3" });
    check(
      "run for real, the command pulls the installer and logs what it says",
      primaryOk.status === 0 &&
        primaryOk.calls.map((call) => call.url).join(",") === PRIMARY_INSTALL_URL &&
        primaryOk.ran === "update" &&
        primaryOk.output.includes("stub installer") &&
        primaryOk.output.includes("mode: update"),
      primaryOk
    );
    check(
      "and the installer's own exit status is what gets recorded",
      primaryOk.exitFile === "3",
      primaryOk.exitFile
    );
    check(
      "the log created by the updater is readable only by its owner",
      primaryOk.logMode === 0o600,
      primaryOk.logMode.toString(8)
    );

    const githubFallback = runPanelUpdater("primary");
    check(
      "when onair fails, the one-click updater tries GitHub next and runs it",
      githubFallback.status === 0 &&
        githubFallback.calls.map((call) => call.url).join(",") === expected.slice(0, 2).join(",") &&
        githubFallback.ran === "update" &&
        githubFallback.exitFile === "0" &&
        /trying backup installers/.test(githubFallback.output),
      githubFallback
    );

    const driveFallback = runPanelUpdater("github");
    check(
      "when onair and GitHub fail, the one-click updater tries Google Drive next and runs it",
      driveFallback.status === 0 &&
        driveFallback.calls.map((call) => call.url).join(",") === expected.slice(0, 3).join(",") &&
        driveFallback.ran === "update" &&
        driveFallback.exitFile === "0",
      driveFallback
    );

    const oneDriveFallback = runPanelUpdater("drive");
    const oneDriveCall = oneDriveFallback.calls.find((call) => call.url.startsWith("https://1drv.ms/"));
    check(
      "when onair, GitHub and Google Drive fail, the one-click updater tries OneDrive and runs it",
      oneDriveFallback.status === 0 &&
        oneDriveFallback.calls.map((call) => call.url).join(",") === expected.join(",") &&
        oneDriveFallback.ran === "update" &&
        oneDriveFallback.exitFile === "0",
      oneDriveFallback
    );
    check(
      "the one-click OneDrive fallback uses a browser user agent and cookie jar",
      oneDriveCall?.ua === true && oneDriveCall?.cookie === true,
      oneDriveCall
    );

    const allFail = runPanelUpdater("all");
    check(
      "when every installer host fails, the one-click updater runs no installer and records failure",
      allFail.status === 0 &&
        allFail.calls.length === 4 &&
        allFail.ran === "" &&
        allFail.exitFile === "1" &&
        /could not download a valid installer/.test(allFail.output),
      allFail
    );

    const htmlFallback = runPanelUpdater("html");
    check(
      "when onair returns an HTML page, the one-click updater rejects it and falls back to GitHub",
      htmlFallback.status === 0 &&
        htmlFallback.calls.map((call) => call.url).join(",") === expected.slice(0, 2).join(",") &&
        htmlFallback.ran === "update" &&
        htmlFallback.exitFile === "0" &&
        /did not return install\.sh/.test(htmlFallback.output),
      htmlFallback
    );

    const customFail = runPanelUpdater("all", {
      LST_UPDATE_SCRIPT: "https://radio.example.com/install.sh",
      LST_UPDATE_BACKUPS: "",
    });
    check(
      "a custom installer gets no backup fallback and records failure when it cannot download",
      customFail.status === 0 &&
        customFail.calls.length === 1 &&
        customFail.calls[0]?.url === "https://radio.example.com/install.sh" &&
        customFail.ran === "" &&
        customFail.exitFile === "1",
      customFail
    );
  } finally {
    fs.rmSync(shellDir, { recursive: true, force: true });
  }
} else {
  console.log("  note  Windows shell — the live command check was skipped");
}

// ---------------------------------------------------------------------------
section("Update · the state machine, on disk");
// ---------------------------------------------------------------------------

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lss-update-"));
const originalGetuid = process.getuid;
const cleanUp = () => {
  if (originalGetuid) {
    Object.defineProperty(process, "getuid", { value: originalGetuid, configurable: true, writable: true });
  }
  fs.rmSync(dir, { recursive: true, force: true });
};

try {
  const idle = updateRun(dir);
  check(
    "a panel that never updated reports nothing rather than a failure",
    !idle.running && idle.exitCode === null && idle.ok === null && idle.fromVersion === APP_VERSION,
    idle
  );

  const guard = updateGuard();
  check(
    "the guard lets a root panel update, and names the reason when it cannot",
    guard.allowed === (typeof process.getuid !== "function" || process.getuid() === 0) &&
      (guard.allowed ? guard.reason === null : typeof guard.reason === "string" && guard.reason.length > 0),
    guard
  );
  // The state-machine checks below use an injected runner and never touch the
  // host; a non-root test runner can still exercise the root-only transition.
  if (!guard.allowed) {
    Object.defineProperty(process, "getuid", { value: () => 0, configurable: true, writable: true });
  }

  // A list rather than a variable: the runner runs later, and the compiler is
  // right that a plain `let` assigned in a callback reads as its initial value.
  const seen: { command: string; env: NodeJS.ProcessEnv }[] = [];
  const first = startUpdate({
    dir,
    toVersion: "9.9.9",
    updateCommand: `curl -fsSL ${PRIMARY_INSTALL_URL} | sh -s -- update`,
    // The real runner detaches the installer; this one only claims to have.
    runner: (command, env) => {
      seen.push({ command, env });
      return { pid: process.pid };
    },
  });
  const running = updateRun(dir);
  check("starting an update reports it started", first.started, first);
  check(
    "and the update reads as running while its process is alive",
    running.running && running.startedAt !== null && running.exitCode === null && running.toVersion === "9.9.9",
    running
  );
  check(
    "the runner got the installer URL and its backup list as environment variables",
    seen[0]?.env.LST_UPDATE_SCRIPT === PRIMARY_INSTALL_URL &&
      seen[0]?.env.LST_UPDATE_BACKUPS === BACKUP_UPDATE_SCRIPTS.join("\n") &&
      !!seen[0]?.env.LST_UPDATE_EXIT,
    seen[0]?.env
  );
  check("and the command it got is the one built here", seen[0]?.command === updateCommandLine(), seen[0]?.command);
  check(
    "the log opens with what is being updated, so an empty log is explainable",
    (updateLogTail(dir, 1)[0] ?? "").startsWith("# ") && (updateLogTail(dir, 1)[0] ?? "").includes(`v${APP_VERSION}`),
    updateLogTail(dir, 2)
  );
  if (fs.existsSync(path.join(dir, "update.log")) && fs.existsSync(path.join(dir, "update.json"))) {
    check(
      "the update state and log files are private to root",
      (fs.statSync(path.join(dir, "update.log")).mode & 0o777) === 0o600 &&
        (fs.statSync(path.join(dir, "update.json")).mode & 0o777) === 0o600
    );
  }

  const second = startUpdate({ dir, runner: () => ({ pid: process.pid }) });
  check("a second update while one runs is refused", !second.started && /already running/i.test(second.reason ?? ""), second);

  const brokenDir = fs.mkdtempSync(path.join(os.tmpdir(), "lss-update-broken-"));
  try {
    const broken = startUpdate({ dir: brokenDir, runner: () => ({ pid: null }) });
    check(
      "a runner that could not start is reported, not left looking like a killed update",
      !broken.started && /could not be started/.test(broken.reason ?? "") && !updateRun(brokenDir).startedAt,
      broken
    );
  } finally {
    fs.rmSync(brokenDir, { recursive: true, force: true });
  }

  const customDir = fs.mkdtempSync(path.join(os.tmpdir(), "lss-update-custom-"));
  try {
    let customEnv: NodeJS.ProcessEnv | null = null;
    const custom = startUpdate({
      dir: customDir,
      updateCommand: "curl -fsSL https://radio.example.com/install.sh | sh -s -- update",
      runner: (_command, env) => {
        customEnv = env;
        return { pid: process.pid };
      },
    });
    check(
      "a release that names a custom installer does not give it the backup list",
      custom.started &&
        customEnv?.LST_UPDATE_SCRIPT === "https://radio.example.com/install.sh" &&
        customEnv?.LST_UPDATE_BACKUPS === "",
      customEnv
    );
  } finally {
    fs.rmSync(customDir, { recursive: true, force: true });
  }

  // The installer finishes: it writes the exit status itself.
  fs.writeFileSync(path.join(dir, "update.exit"), "0\n");
  const done = updateRun(dir);
  check(
    "a finished update reports its exit status and reads as success",
    !done.running && done.exitCode === 0 && done.ok === true && done.finishedAt !== null,
    done
  );

  fs.writeFileSync(path.join(dir, "update.exit"), "2\n");
  const failed = updateRun(dir);
  check("a non-zero status is a failure, with the code kept", failed.exitCode === 2 && failed.ok === false, failed);

  // A previous run's status must not make the next one look finished at once.
  const again = startUpdate({ dir, runner: () => ({ pid: process.pid }) });
  check(
    "a new update clears the previous exit status instead of inheriting it",
    again.started && updateRun(dir).running && updateRun(dir).exitCode === null,
    updateRun(dir)
  );

  // Killed half-way: no exit status, and the pid is gone.
  fs.writeFileSync(
    path.join(dir, "update.json"),
    JSON.stringify({ startedAt: new Date().toISOString(), fromVersion: "1.1.0", toVersion: null, pid: 2147483000 })
  );
  const killed = updateRun(dir);
  check(
    "an updater that died without reporting is 'no result', not a failure anyone caused",
    !killed.running && killed.exitCode === null && killed.ok === null && killed.startedAt !== null,
    killed
  );
  check("the log survives a restart — it is a file, not memory", fs.existsSync(updateLogPath(dir)));

  fs.writeFileSync(
    path.join(dir, "update.log"),
    Array.from({ length: 200 }, (_, index) => `line ${index + 1}`).join("\n") + "\n"
  );
  const tail = updateLogTail(dir, 60);
  check("the log the card shows is the tail, in order", tail.length === 60 && tail[59] === "line 200", tail.slice(0, 2));
  check("and a log that does not exist is an empty list, not an error", updateLogTail(path.join(dir, "nope")).length === 0);
} finally {
  cleanUp();
}

// ---------------------------------------------------------------------------
section("Update · the card and the route it calls");
// ---------------------------------------------------------------------------

const route = read("src/app/api/admin/update/route.ts");
check("the update route is admin-only", /user\.role !== "admin"/.test(route) && /requireUserApi/.test(route));
check(
  "it reads back what the release check found, and the on-disk state",
  /getAutoUpdateReport/.test(route) && /updateRun\(dataDir\)/.test(route) && /updateLogTail/.test(route)
);
check(
  "it starts the installer in the background rather than waiting for the restart",
  /startUpdate\(\{/.test(route) && !/await .*startUpdate/.test(route)
);
check("and refuses to start when nothing newer exists", /already on the newest release/.test(route));
check(
  "the route builds the manual command URL from the panel's own origin",
  route.includes("manualUpdateScript(detail?.hosted?.updateCommand ?? null, origin)") &&
    route.includes("panelOrigin(") &&
    (route.match(/requestOrigin\(req\)/g) ?? []).length >= 2,
  route
);

const card = read("src/components/panel-update.tsx");
check(
  "the card's Run it yourself command uses the script URL the route returns",
  /Run it yourself:[\s\S]*?curl -fsSL \{report\.script\} \| sudo sh -s -- update/.test(card),
  card
);
check(
  "the card asks before it updates, and says the stations keep running",
  /confirm\(/.test(card) && /keep running/.test(card)
);
check(
  "it polls only while an update runs",
  /report\?\.status\.running/.test(card) && /setInterval/.test(card)
);
check(
  "and it tolerates the panel being away while it restarts",
  /Waiting for the panel to answer again/.test(card)
);
check(
  "it has its own Server settings tab, and is no longer on the Server page",
  /<PanelUpdate \/>/.test(read("src/app/admin/settings/update/page.tsx")) &&
    !/<PanelUpdate \/>/.test(read("src/app/admin/settings/page.tsx"))
);
check(
  "the tab bar links to it",
  /label: "Update", href: "\/admin\/settings\/update"/.test(read("src/components/settings-tabs.tsx"))
);
check(
  "and the overview's 'available' badge leads to that tab",
  /admin\/settings\/update/.test(read("src/components/release-check.tsx"))
);

// ---------------------------------------------------------------------------
section("Update · update.sh falls back to backup installers");
// ---------------------------------------------------------------------------

const updateSh = read("public/update.sh");
const installSh = read("public/install.sh");
function quotedList(source: string, name: string): string[] {
  const block = new RegExp(`^${name}="([\\s\\S]*?)"$`, "m").exec(source)?.[1] ?? "";
  return block
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("https://"));
}
const installBackups = quotedList(installSh, "BACKUP_INSTALL_URLS");
const updateBackups = quotedList(updateSh, "BACKUP_INSTALLERS");

check(
  "update.sh defaults to the onair installer",
  updateSh.includes('PRIMARY_INSTALLER="https://onair.letsstreamit.com/install.sh"') &&
    updateSh.includes('INSTALLER="${LST_UPDATE_SCRIPT:-$PRIMARY_INSTALLER}"'),
  updateSh.split("\n").filter((line) => line.includes("INSTALLER="))
);
check(
  "update.sh lists the same GitHub, Google Drive and OneDrive backups as install.sh",
  installBackups.length === 3 && JSON.stringify(updateBackups) === JSON.stringify(installBackups),
  updateBackups
);
check(
  "the panel updater lists the same backups as update.sh and install.sh",
  JSON.stringify([...BACKUP_UPDATE_SCRIPTS]) === JSON.stringify(installBackups),
  { panel: BACKUP_UPDATE_SCRIPTS, updateSh: updateBackups, installSh: installBackups }
);
check(
  "update.sh checks the downloaded file is install.sh before it runs it",
  updateSh.includes("grep -q '^#!/bin/sh'") && updateSh.includes("grep -q '^SCRIPT_RELEASE='")
);
check(
  "OneDrive backup downloads use a browser user agent and cookie jar",
  updateSh.includes("https://1drv.ms/*|https://onedrive.live.com/*") &&
    updateSh.includes('-A "$ONEDRIVE_UA" -c "$JAR" -b "$JAR"'),
  updateSh.split("\n").filter((line) => line.includes("ONEDRIVE") || line.includes("JAR"))
);
check(
  "an explicit LST_UPDATE_SCRIPT is used without backup fallback",
  /elif \[ -n "\$\{LST_UPDATE_SCRIPT:-\}" \]; then\n[\s\S]*?exit 1\nelse\n[\s\S]*?for BACKUP_INSTALLER in \$BACKUP_INSTALLERS/.test(
    updateSh
  )
);

if (process.platform !== "win32") {
  const fallbackDir = fs.mkdtempSync(path.join(os.tmpdir(), "lss-update-fallback-"));
  try {
    const binDir = path.join(fallbackDir, "bin");
    fs.mkdirSync(binDir);
    const fakeInstaller = path.join(fallbackDir, "fake-install.sh");
    fs.writeFileSync(
      fakeInstaller,
      '#!/bin/sh\nSCRIPT_RELEASE="1.1.12"\nprintf "%s\\n" "ran" "$1" > "$RUN_LOG"\nexit "${FAKE_INSTALLER_EXIT:-0}"\n',
      { mode: 0o755 }
    );
    fs.writeFileSync(
      path.join(binDir, "curl"),
      `#!/bin/sh
out=""
url=""
ua=0
cookie=0
while [ $# -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift 2 ;;
    -A) ua=1; shift 2 ;;
    -c|-b) cookie=1; shift 2 ;;
    --proto|--proto-redir) shift 2 ;;
    https://*) url="$1"; shift ;;
    *) shift ;;
  esac
done
printf '%s\\t%s\\t%s\\n' "$url" "$ua" "$cookie" >> "$CURL_LOG"
case "$FAIL_MODE" in
  primary) case "$url" in https://onair.letsstreamit.com/*) exit 22 ;; esac ;;
  github) case "$url" in https://onair.letsstreamit.com/*|https://raw.githubusercontent.com/*) exit 22 ;; esac ;;
  drive) case "$url" in https://onair.letsstreamit.com/*|https://raw.githubusercontent.com/*|https://drive.usercontent.google.com/*) exit 22 ;; esac ;;
  all) exit 22 ;;
  html) case "$url" in https://onair.letsstreamit.com/*) printf '<!DOCTYPE html>\\n<html>blocked</html>\\n' > "$out"; exit 0 ;; esac ;;
esac
cp "$FAKE_INSTALLER" "$out"
`,
      { mode: 0o755 }
    );

    function runUpdateSh(
      mode: string,
      extraEnv: Record<string, string> = {}
    ): {
      status: number | null;
      calls: { url: string; ua: boolean; cookie: boolean }[];
      ran: string[];
      stderr: string;
    } {
      const runDir = fs.mkdtempSync(path.join(fallbackDir, `${mode}-`));
      const curlLog = path.join(runDir, "curl.log");
      const runLog = path.join(runDir, "run.log");
      const result = spawnSync("sh", [path.join(process.cwd(), "public", "update.sh")], {
        env: {
          ...process.env,
          PATH: `${binDir}:${process.env.PATH ?? ""}`,
          TMPDIR: runDir,
          CURL_LOG: curlLog,
          RUN_LOG: runLog,
          FAIL_MODE: mode,
          FAKE_INSTALLER: fakeInstaller,
          LST_UPDATE_SCRIPT: "",
          ...extraEnv,
        },
        encoding: "utf8",
      });
      const calls = fs.existsSync(curlLog)
        ? fs
            .readFileSync(curlLog, "utf8")
            .trim()
            .split("\n")
            .filter(Boolean)
            .map((line) => {
              const [url, ua, cookie] = line.split("\t");
              return { url, ua: ua === "1", cookie: cookie === "1" };
            })
        : [];
      const ran = fs.existsSync(runLog)
        ? fs.readFileSync(runLog, "utf8").trim().split("\n").filter(Boolean)
        : [];
      return { status: result.status, calls, ran, stderr: result.stderr ?? "" };
    }

    const expected = [PRIMARY_INSTALL_URL, ...updateBackups];
    const primaryOk = runUpdateSh("none");
    check(
      "when onair works, update.sh runs it and does not call a backup",
      primaryOk.status === 0 &&
        primaryOk.calls.map((call) => call.url).join(",") === PRIMARY_INSTALL_URL &&
        primaryOk.ran.join(",") === "ran,update",
      primaryOk
    );

    const githubFallback = runUpdateSh("primary");
    check(
      "when onair fails, update.sh tries GitHub next and runs it",
      githubFallback.status === 0 &&
        githubFallback.calls.map((call) => call.url).join(",") === expected.slice(0, 2).join(",") &&
        githubFallback.ran.join(",") === "ran,update",
      githubFallback
    );

    const driveFallback = runUpdateSh("github");
    check(
      "when onair and GitHub fail, update.sh tries Google Drive next and runs it",
      driveFallback.status === 0 &&
        driveFallback.calls.map((call) => call.url).join(",") === expected.slice(0, 3).join(",") &&
        driveFallback.ran.join(",") === "ran,update",
      driveFallback
    );

    const oneDriveFallback = runUpdateSh("drive");
    const oneDriveCall = oneDriveFallback.calls.find((call) => call.url.startsWith("https://1drv.ms/"));
    check(
      "when onair, GitHub and Google Drive fail, update.sh tries OneDrive and runs it",
      oneDriveFallback.status === 0 &&
        oneDriveFallback.calls.map((call) => call.url).join(",") === expected.join(",") &&
        oneDriveFallback.ran.join(",") === "ran,update",
      oneDriveFallback
    );
    check(
      "the OneDrive fallback uses a browser user agent and cookie jar",
      oneDriveCall?.ua === true && oneDriveCall?.cookie === true,
      oneDriveCall
    );

    const allFail = runUpdateSh("all");
    check(
      "when every host fails, update.sh exits non-zero and runs no installer",
      allFail.status !== 0 &&
        allFail.calls.length === 4 &&
        allFail.ran.length === 0 &&
        /could not download a valid installer/.test(allFail.stderr),
      allFail
    );

    const htmlFallback = runUpdateSh("html");
    check(
      "when onair returns an HTML page, update.sh rejects it and falls back to GitHub",
      htmlFallback.status === 0 &&
        htmlFallback.calls.map((call) => call.url).join(",") === expected.slice(0, 2).join(",") &&
        htmlFallback.ran.join(",") === "ran,update" &&
        /did not return install\.sh/.test(htmlFallback.stderr),
      htmlFallback
    );

    const customFail = runUpdateSh("all", { LST_UPDATE_SCRIPT: "https://example.test/install.sh" });
    check(
      "an explicit LST_UPDATE_SCRIPT is not sent to the backup hosts",
      customFail.status !== 0 &&
        customFail.calls.length === 1 &&
        customFail.calls[0]?.url === "https://example.test/install.sh" &&
        customFail.ran.length === 0,
      customFail
    );

    const exitStatus = runUpdateSh("none", { FAKE_INSTALLER_EXIT: "7" });
    check("update.sh keeps the installer's exit status", exitStatus.status === 7, exitStatus);
  } finally {
    fs.rmSync(fallbackDir, { recursive: true, force: true });
  }
} else {
  console.log("  note  Windows shell — the update.sh fallback checks were skipped");
}

console.log(`\n${checks} checks · ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
process.exit(failures === 0 ? 0 : 1);
