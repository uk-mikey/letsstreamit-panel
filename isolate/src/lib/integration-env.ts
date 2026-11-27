/**
 * Where an optional service's credentials live: a root-owned file on *your*
 * server, written by Admin → Integrations and read by every panel process.
 *
 * Why a file and not a database row. The panel's own settings table is the right
 * home for a value the panel owns (mail relay, Turnstile, the provisioning key)
 * and it is what those tabs use. But most of the integrations here are read by
 * code that must stay *synchronous* — `muxConfigured()`, `searchConfigured()`,
 * `heartbeatStatus()` and friends are called from the scheduler, from request
 * paths, from status pages and from twenty verification scripts — and a database
 * read is asynchronous. Rather than turn twenty modules and their call sites
 * upside down, the values are stored in one plain file:
 *
 *   * it is on the operator's own server (`<data>/integrations.env`, beside the
 *     media and station directories), never in the hosting environment and never
 *     in the browser;
 *   * a read is a `stat` plus (on change) a `readFileSync`, so it costs
 *     microseconds and stays synchronous;
 *   * the `stat` is compared on every read, so a save in one process is visible
 *     to every other process on the next call — no cache to invalidate, no TTL
 *     window where a saved key is silently not in force;
 *   * it is a text file an operator can read, back up, chmod, or replace by hand
 *     if the panel is down.
 *
 * **A server environment variable always wins.** A host that keeps secrets in
 * systemd, Docker or a secret manager is not asked to move them: if the variable
 * exists in the process environment, that is the value in force and the admin tab
 * says so per field. That also means every existing `process.env`-driven
 * deployment and every verification script keeps behaving exactly as before.
 *
 * The file is written `0600` in a directory the panel already owns, and the
 * `/source` archive route is an allow-list of source paths, so it cannot leak
 * through the source download.
 */

import fs from "node:fs";
import path from "node:path";
import { BASE_DIR } from "./streams";
import { INTEGRATION_KEYS, integrationKey, type IntegrationKey } from "./integration-keys";

/** File name inside the panel's data directory. */
export const INTEGRATION_ENV_FILE = "integrations.env";

const HEADER = [
  "# LetsStreamIt — integration credentials, written by Admin → Integrations.",
  "#",
  "# Passwords and keys an optional service needs (Mux, Meilisearch, S3, Stripe…).",
  "# One KEY=value per line; a variable that is already set in this process's",
  "# environment overrides whatever is written here. Keep this file unreadable",
  "# by others: chmod 600.",
  "",
].join("\n");

export function integrationEnvPath(): string {
  return path.join(BASE_DIR, INTEGRATION_ENV_FILE);
}

/* --------------------------------------------------------------------------- *
 * Reading
 * ------------------------------------------------------------------------ */

type Cached = { mtimeMs: number; size: number; values: Record<string, string> };
let cache: Cached | null = null;

function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    // Only plain shell-style names: a malformed line is ignored rather than
    // stored under a name nothing will ever read.
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = line.slice(eq + 1).trim();
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
      value = value
        .slice(1, -1)
        .replace(/\\"/g, '"')
        .replace(/\\\\/g, "\\")
        .replace(/\\n/g, "\n");
    }
    if (value !== "") out[key] = value;
  }
  return out;
}

/**
 * Everything stored in the file, re-read whenever it has changed.
 *
 * A missing or unreadable file is an empty map, never an exception: a corrupted
 * credentials file must not take the panel down, it must only leave services
 * unconfigured (which is the state every install starts in).
 */
export function readIntegrationEnv(): Record<string, string> {
  const file = integrationEnvPath();
  try {
    const stat = fs.statSync(file);
    if (cache && cache.mtimeMs === stat.mtimeMs && cache.size === stat.size) return cache.values;
    const values = parseEnv(fs.readFileSync(file, "utf8"));
    cache = { mtimeMs: stat.mtimeMs, size: stat.size, values };
    return values;
  } catch {
    cache = null;
    return {};
  }
}

/** Where a value comes from, for the admin form. */
export type IntegrationSource = "server" | "panel" | "none";

export function integrationValueSource(env: string): IntegrationSource {
  if ((process.env[env] || "").trim() !== "") return "server";
  if ((readIntegrationEnv()[env] || "").trim() !== "") return "panel";
  return "none";
}

/**
 * The value in force for one variable: the server's own environment first (a
 * host that sets it explicitly wins), then the file this panel writes.
 */
export function integrationValue(env: string): string {
  const fromEnv = (process.env[env] || "").trim();
  if (fromEnv !== "") return fromEnv;
  return (readIntegrationEnv()[env] || "").trim();
}

/** True when every one of these variables has a value. */
export function integrationConfigured(...envs: string[]): boolean {
  return envs.every((e) => integrationValue(e) !== "");
}

/** True when at least one of these variables has a value. */
export function anyIntegrationConfigured(...envs: string[]): boolean {
  return envs.some((e) => integrationValue(e) !== "");
}

/* --------------------------------------------------------------------------- *
 * Writing
 * ------------------------------------------------------------------------ */

function quote(value: string): string {
  // Plain when it survives a round trip through the parser untouched.
  if (/^[A-Za-z0-9._:/@+~-]+$/.test(value)) return value;
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`;
}

function serialise(values: Record<string, string>): string {
  const body = Object.keys(values)
    .sort()
    .map((key) => `${key}=${quote(values[key])}`)
    .join("\n");
  return `${HEADER}${body}${body ? "\n" : ""}`;
}

/**
 * Write the whole map atomically, `0600`.
 *
 * The write goes to a temporary file in the same directory and is renamed into
 * place, so a reader either sees the old file or the new one — never a half
 * written one. A failure to write is thrown: the admin who pressed Save has to
 * be told, unlike a read failure which is only "not configured".
 */
function writeFile(values: Record<string, string>): void {
  const file = integrationEnvPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, serialise(values), { mode: 0o600 });
  fs.renameSync(tmp, file);
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    // A filesystem without POSIX modes (a mounted volume, Windows): the file
    // still carries no more than the directory does.
  }
  // Reading straight back is what makes this process current without waiting for
  // a stat comparison, and it proves what was written parses.
  const stat = fs.statSync(file);
  cache = { mtimeMs: stat.mtimeMs, size: stat.size, values: parseEnv(fs.readFileSync(file, "utf8")) };
}

export type SaveResult = { saved: string[]; ignored: string[]; file: string };

/**
 * Save values from the admin form.
 *
 *   * a name that is not in the catalogue is ignored (and reported), so a stray
 *     form field can never write an arbitrary variable;
 *   * an empty string clears that key;
 *   * keys not mentioned are left exactly as they were, so saving one field of
 *     one card cannot wipe another.
 */
export function saveIntegrationValues(input: Record<string, unknown>): SaveResult {
  const saved: string[] = [];
  const ignored: string[] = [];
  const values = { ...readIntegrationEnv() };

  for (const [rawName, rawValue] of Object.entries(input)) {
    const name = rawName.trim();
    const def = integrationKey(name);
    if (!def || def.serverOnly) {
      ignored.push(name);
      continue;
    }
    const value = typeof rawValue === "string" ? rawValue.replace(/[\r\n]+/g, " ").trim() : "";
    if (value === "") delete values[name];
    else values[name] = value;
    saved.push(name);
  }

  writeFile(values);
  return { saved, ignored, file: integrationEnvPath() };
}

/** Remove stored values (the server's own environment, if set, still applies). */
export function clearIntegrationValues(names: string[]): SaveResult {
  const values = { ...readIntegrationEnv() };
  const cleared: string[] = [];
  const ignored: string[] = [];
  for (const rawName of names) {
    const name = rawName.trim();
    const def = integrationKey(name);
    if (!def || def.serverOnly) {
      ignored.push(name);
      continue;
    }
    if (name in values) {
      delete values[name];
      cleared.push(name);
    }
  }
  writeFile(values);
  return { saved: cleared, ignored, file: integrationEnvPath() };
}

/* --------------------------------------------------------------------------- *
 * What the admin form needs
 * ------------------------------------------------------------------------ */

export type IntegrationKeyState = {
  env: string;
  integration: string;
  label: string;
  secret: boolean;
  hint: string;
  example: string;
  serverOnly: boolean;
  source: IntegrationSource;
  /** True when a value is in force (from either home). */
  set: boolean;
  /**
   * The value, for a field the form has to show. Always "" for a secret — a
   * secret that has been saved is reported as `set`, never echoed back.
   */
  value: string;
};

function stateFor(def: IntegrationKey): IntegrationKeyState {
  const source = integrationValueSource(def.env);
  const value = source === "none" ? "" : integrationValue(def.env);
  return {
    env: def.env,
    integration: def.integration,
    label: def.label,
    secret: def.secret,
    hint: def.hint,
    example: def.example ?? "",
    serverOnly: Boolean(def.serverOnly),
    source,
    set: value !== "",
    value: def.secret ? "" : value,
  };
}

/** Every catalogue entry with its current state. Never includes a secret. */
export function integrationKeyStates(): IntegrationKeyState[] {
  return INTEGRATION_KEYS.map(stateFor);
}
