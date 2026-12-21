/**
 * One-click updates for a self-hosted panel.
 *
 * The installer already knows how to update this box (`install.sh update`:
 * refresh the source, reinstall dependencies, rebuild, restart the panel). What
 * an operator could not do was start that from the panel and watch it — the
 * admin screen could only say a newer release exists. This module runs the same
 * installer in the background, writes its output to a log the admin screen can
 * poll, and leaves the result on disk, because the panel is restarted half-way
 * through and anything held in memory would not survive to be read back.
 *
 * Three things make that work:
 *
 *  - the updater has to outlive this process: `install.sh update` restarts the
 *    panel, and stopping a systemd unit kills every process in its cgroup. So
 *    the command runs in its own scope (`systemd-run --scope`) where systemd is
 *    present, and detached (`setsid` via `detached: true`) where it is not;
 *  - the result must not be in this process: the shell that runs the installer
 *    writes the exit status to a file, so the restarted panel reads it back
 *    (./panel-update.ts is imported fresh, the file is not);
 *  - the command must never be the feed's verbatim: only the documented
 *    `curl … | sh -s -- update` line is accepted and only its URL is taken —
 *    the command that runs is the one this file builds, with the URL passed as
 *    an environment variable so a hostile manifest cannot inject a second
 *    command.
 *
 * The state files live beside the data directory install.sh already owns
 * (`/var/lib/letsstreamit`), which an update never clears: update.json (what was
 * started, and by which pid), update.exit (the installer's exit status) and
 * update.log (everything it printed).
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { APP_VERSION } from "./version";

/** The installer a release falls back to when its document names none. */
export const DEFAULT_UPDATE_SCRIPT = "https://onair.letsstreamit.com/install.sh";

/**
 * Backup copies of install.sh, in the order the one-click updater tries them
 * when onair does not answer. Same URLs as BACKUP_INSTALL_URLS in
 * public/install.sh and BACKUP_INSTALLERS in public/update.sh.
 */
export const BACKUP_UPDATE_SCRIPTS = [
  "https://raw.githubusercontent.com/uk-mikey/letsstreamit-installer/main/install.sh",
  "https://drive.usercontent.google.com/download?id=1aCDu6SNNMICDVpPwFfzw_RgqTSLSvkgq&export=download&confirm=t",
  "https://1drv.ms/u/c/a465a359eb6dceb4/IQBWOrpabVHJQpwbEe-J9YxwAVgbOTrPXqIeepRskqLVb-E?download=1",
] as const;

/** Where install.sh keeps the panel's data; the updater's files live here too. */
export const DEFAULT_DATA_DIR = "/var/lib/letsstreamit";

/**
 * The data directory this process actually uses — the same rule the app and the
 * installer's uninstall flow keep (streams.ts writableBase()): the system path
 * when it exists, the app's own `.data` tree otherwise. Putting the log and the
 * exit status in the directory the install really owns is what makes them
 * survive the update.
 */
export function defaultDataDir(): string {
  try {
    if (fs.statSync(DEFAULT_DATA_DIR).isDirectory()) return DEFAULT_DATA_DIR;
  } catch {
    // No system directory: a source checkout (npm run dev) keeps its data here.
  }
  return path.join(process.cwd(), ".data", "letsstreamit");
}

const STATE_FILE = "update.json";
const EXIT_FILE = "update.exit";
const LOG_FILE = "update.log";

export type UpdateRun = {
  running: boolean;
  startedAt: string | null;
  finishedAt: string | null;
  exitCode: number | null;
  fromVersion: string;
  toVersion: string | null;
  /**
   * `true` when the installer reported 0, `false` when it reported anything
   * else, `null` while it is running or when it never reported at all (killed,
   * or the host lost power) — a result nobody saw is not a result.
   */
  ok: boolean | null;
};

type StartedFile = {
  startedAt: string;
  fromVersion: string;
  toVersion: string | null;
  pid: number | null;
};

function statePath(dir: string): string {
  return path.join(dir, STATE_FILE);
}

function exitPath(dir: string): string {
  return path.join(dir, EXIT_FILE);
}

export function updateLogPath(dir: string = defaultDataDir()): string {
  return path.join(dir, LOG_FILE);
}

function readStarted(dir: string): StartedFile | null {
  try {
    const raw = JSON.parse(fs.readFileSync(statePath(dir), "utf8")) as Partial<StartedFile>;
    if (!raw || typeof raw.startedAt !== "string" || !raw.startedAt) return null;
    return {
      startedAt: raw.startedAt,
      fromVersion: typeof raw.fromVersion === "string" && raw.fromVersion ? raw.fromVersion : APP_VERSION,
      toVersion: typeof raw.toVersion === "string" ? raw.toVersion : null,
      pid: typeof raw.pid === "number" && raw.pid > 0 ? raw.pid : null,
    };
  } catch {
    return null;
  }
}

function readExit(dir: string): { code: number; at: string } | null {
  try {
    const text = fs.readFileSync(exitPath(dir), "utf8").trim();
    const code = Number.parseInt(text, 10);
    if (!Number.isFinite(code)) return null;
    return { code, at: fs.statSync(exitPath(dir)).mtime.toISOString() };
  } catch {
    return null;
  }
}

/** Is that pid still running? A pid we never had cannot be waited on. */
function alive(pid: number | null): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * How the last (or current) update stands, read entirely from disk so the
 * answer is the same before and after the restart the update performs.
 */
export function updateRun(dir: string = defaultDataDir()): UpdateRun {
  const started = readStarted(dir);
  if (!started) {
    return {
      running: false,
      startedAt: null,
      finishedAt: null,
      exitCode: null,
      fromVersion: APP_VERSION,
      toVersion: null,
      ok: null,
    };
  }
  const exited = readExit(dir);
  if (exited) {
    return {
      running: false,
      startedAt: started.startedAt,
      finishedAt: exited.at,
      exitCode: exited.code,
      fromVersion: started.fromVersion,
      toVersion: started.toVersion,
      ok: exited.code === 0,
    };
  }
  return {
    running: alive(started.pid),
    startedAt: started.startedAt,
    finishedAt: null,
    exitCode: null,
    fromVersion: started.fromVersion,
    toVersion: started.toVersion,
    ok: null,
  };
}

/** The last lines of the updater's output, for the admin screen. */
export function updateLogTail(dir: string = defaultDataDir(), maxLines = 60): string[] {
  let handle: number | null = null;
  try {
    const file = updateLogPath(dir);
    const size = fs.statSync(file).size;
    const length = Math.min(size, 32 * 1024);
    const buffer = Buffer.alloc(length);
    handle = fs.openSync(file, "r");
    fs.readSync(handle, buffer, 0, length, Math.max(0, size - length));
    const lines = buffer.toString("utf8").split(/\r?\n/);
    // A log cut mid-line starts with a fragment; drop it rather than show half
    // a sentence as if it were a line the updater wrote.
    if (size > length) lines.shift();
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    return lines.slice(-maxLines);
  } catch {
    return [];
  } finally {
    if (handle !== null) {
      try {
        fs.closeSync(handle);
      } catch {
        // Nothing to do: the read already returned what it could.
      }
    }
  }
}

export type UpdateGuard = { allowed: boolean; reason: string | null };

/**
 * Whether this process can update at all. The installer rebuilds the app and
 * restarts the service, so it needs root; saying so up front is better than a
 * button that fails with "permission denied" twenty lines into a log.
 */
export function updateGuard(): UpdateGuard {
  if (process.platform === "win32") {
    return {
      allowed: false,
      reason: "The panel's installer is a POSIX shell script — update from the Linux host that runs the panel.",
    };
  }
  if (typeof process.getuid === "function" && process.getuid() !== 0) {
    return {
      allowed: false,
      reason: `The panel is not running as root, and updating means rebuilding and restarting it. Run the installer as root instead: curl -fsSL ${DEFAULT_UPDATE_SCRIPT} | sudo sh -s -- update`,
    };
  }
  return { allowed: true, reason: null };
}

/**
 * The installer URL a release's update line names — or this project's own
 * installer when it names none, or names something that is not the documented
 * one-liner. Only an https URL with no embedded credentials is taken from the
 * feed: the updater runs as root.
 */
export function installScriptFrom(updateCommand: string | null | undefined): string {
  const line = (updateCommand ?? "").trim().replace(/\s+/g, " ");
  const match = /^curl\s+-fsSL\s+'?([^'|\s]+)'?\s*\|\s*sh\s+-s\s+--\s+update$/.exec(line);
  const candidate = match?.[1] ?? "";
  try {
    const parsed = new URL(candidate);
    if (
      parsed.protocol === "https:" &&
      parsed.hostname &&
      !parsed.username &&
      !parsed.password
    ) {
      return parsed.toString();
    }
  } catch {
    // Fall through to the project's own installer.
  }
  return DEFAULT_UPDATE_SCRIPT;
}

/** Only the onair primary gets the project's backup installers. */
export function updateBackupScripts(primary: string): string[] {
  return primary === DEFAULT_UPDATE_SCRIPT ? [...BACKUP_UPDATE_SCRIPTS] : [];
}

/**
 * The script URL the update card's "Run it yourself" command should use.
 * For the onair installer it points at this panel's /update.sh, which tries
 * onair first and falls back to the same GitHub, Google Drive and OneDrive
 * copies as the one-click updater. A custom installer is used alone.
 */
export function manualUpdateScript(updateCommand: string | null | undefined, origin: string): string {
  const primary = installScriptFrom(updateCommand);
  if (updateBackupScripts(primary).length === 0) return primary;
  return `${origin.trim().replace(/\/+$/, "")}/update.sh`;
}

/**
 * The shell the update runs under. Everything it needs arrives as environment
 * variables (no interpolation of a feed's text into a command), it appends its
 * output to the log the panel reads, and it writes the installer's exit status
 * where the next page load can find it. A downloaded file is checked to be
 * install.sh before it is run, and onair failures try the backups in order.
 */
export function updateCommandLine(): string {
  return [
    // Keep the log, downloaded installer and cookie jar private to root.
    "umask 077",
    'exec >>"$LST_UPDATE_LOG" 2>&1',
    'TMP="$(mktemp "${TMPDIR:-/tmp}/letsstreamit-update.XXXXXX")" || { echo "panel-update: cannot create a temporary file"; printf "1\\n" > "$LST_UPDATE_EXIT"; exit 1; }',
    'JAR="$TMP.cookies"',
    "trap 'rm -f \"$TMP\" \"$JAR\"' 0 HUP INT TERM",
    'ONEDRIVE_UA="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"',
    "download_installer() {",
    '  DL_URL="$1"',
    '  case "$DL_URL" in',
    '    *://1drv.ms/*|*://onedrive.live.com/*)',
    '      case "$DL_URL" in *"?"*) ;; *) DL_URL="$DL_URL?download=1" ;; esac',
    '      : > "$JAR"',
    "      if curl --proto '=https' --proto-redir '=https' --tlsv1.2 -fsSL -A \"$ONEDRIVE_UA\" -c \"$JAR\" -b \"$JAR\" -o \"$TMP\" \"$DL_URL\" </dev/null; then return 0; fi",
    "      return 1 ;;",
    "  esac",
    "  curl --proto '=https' --proto-redir '=https' --tlsv1.2 -fsSL -o \"$TMP\" \"$DL_URL\" </dev/null",
    "}",
    "try_installer() {",
    '  rm -f "$TMP"',
    '  if ! download_installer "$1"; then echo "panel-update: could not download the installer from $1"; return 1; fi',
    "  if ! grep -q '^#!/bin/sh' \"$TMP\" || ! grep -q '^SCRIPT_RELEASE=' \"$TMP\"; then echo \"panel-update: $1 did not return install.sh\"; return 1; fi",
    "  return 0",
    "}",
    "FOUND=0",
    'if try_installer "$LST_UPDATE_SCRIPT"; then',
    "  FOUND=1",
    'elif [ -n "${LST_UPDATE_BACKUPS:-}" ]; then',
    '  echo "panel-update: onair installer failed — trying backup installers"',
    '  for BACKUP_SCRIPT in $LST_UPDATE_BACKUPS; do',
    '    echo "panel-update: trying $BACKUP_SCRIPT"',
    '    if try_installer "$BACKUP_SCRIPT"; then FOUND=1; break; fi',
    '  done',
    '  if [ "$FOUND" != "1" ]; then echo "panel-update: could not download a valid installer from onair or any backup"; fi',
    "else",
    '  echo "panel-update: could not download a valid installer from $LST_UPDATE_SCRIPT"',
    "fi",
    'if [ "$FOUND" = "1" ]; then',
    '  sh "$TMP" update',
    '  printf "%s\\n" "$?" > "$LST_UPDATE_EXIT"',
    "else",
    '  printf "1\\n" > "$LST_UPDATE_EXIT"',
    "fi",
  ].join("\n");
}

/** Run the command in its own scope, so the panel's restart cannot kill it. */
function inOwnScope(): boolean {
  try {
    if (!fs.existsSync("/run/systemd/system")) return false;
    return fs.existsSync("/usr/bin/systemd-run") || fs.existsSync("/bin/systemd-run");
  } catch {
    return false;
  }
}

/** Injected by scripts/verify-update.ts; production uses spawn(). */
export type UpdateRunner = (command: string, env: NodeJS.ProcessEnv) => { pid: number | null };

const spawnRunner: UpdateRunner = (command, env) => {
  const options = { detached: true, stdio: "ignore" as const, cwd: "/", env };
  const child = inOwnScope()
    ? spawn(
        "systemd-run",
        [
          "--scope",
          "--quiet",
          "--collect",
          `--unit=letsstreamit-update-${Date.now()}`,
          "sh",
          "-c",
          command,
        ],
        options
      )
    : spawn("sh", ["-c", command], options);
  // The child is unreferenced below: a listener here would keep the panel's
  // event loop on a process that outlives it, and would crash the request when
  // the scope has already gone.
  child.on("error", () => undefined);
  child.unref();
  return { pid: child.pid ?? null };
};

export type StartUpdateOptions = {
  dir?: string;
  /** The release's own update line, when its manifest carried one. */
  updateCommand?: string | null;
  toVersion?: string | null;
  runner?: UpdateRunner;
};

/**
 * Start an update in the background. Returns at once: the caller's request is
 * answered before the installer replaces the build under it.
 */
export function startUpdate(options: StartUpdateOptions = {}): { started: boolean; reason: string | null } {
  const dir = options.dir ?? defaultDataDir();
  const current = updateRun(dir);
  if (current.running) return { started: false, reason: "An update is already running on this panel." };

  const guard = updateGuard();
  if (!guard.allowed) return { started: false, reason: guard.reason };

  const script = installScriptFrom(options.updateCommand ?? null);
  const backupScripts = updateBackupScripts(script);
  try {
    fs.mkdirSync(dir, { recursive: true });
    // An old exit status would make this run look finished the moment it began.
    fs.rmSync(exitPath(dir), { force: true });
    const logPath = updateLogPath(dir);
    fs.writeFileSync(
      logPath,
      `# ${new Date().toISOString()} updating from v${APP_VERSION}${options.toVersion ? ` to v${options.toVersion}` : ""}\n`,
      { mode: 0o600 }
    );
    try {
      fs.chmodSync(logPath, 0o600);
    } catch {
      /* filesystems without POSIX modes */
    }
    const runner = options.runner ?? spawnRunner;
    const { pid } = runner(updateCommandLine(), {
      ...process.env,
      LST_UPDATE_SCRIPT: script,
      LST_UPDATE_BACKUPS: backupScripts.join("\n"),
      LST_UPDATE_LOG: updateLogPath(dir),
      LST_UPDATE_EXIT: exitPath(dir),
    });
    if (pid === null) {
      // spawn() reported an error before the child existed: nothing is running,
      // and a state file would make the next read look like a killed update.
      return { started: false, reason: "The updater could not be started on this host." };
    }
    const started: StartedFile = {
      startedAt: new Date().toISOString(),
      fromVersion: APP_VERSION,
      toVersion: options.toVersion ?? null,
      pid,
    };
    const state = statePath(dir);
    fs.writeFileSync(state, JSON.stringify(started), { mode: 0o600 });
    try {
      fs.chmodSync(state, 0o600);
    } catch {
      /* filesystems without POSIX modes */
    }
    return { started: true, reason: null };
  } catch (err) {
    return { started: false, reason: `Could not start the updater: ${(err as Error).message}` };
  }
}
