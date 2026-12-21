#!/usr/bin/env tsx
/**
 * Installer · every published host serves the same bytes.
 *
 * One publish touches four documented installers: onair (primary), the
 * installer repo on GitHub, a Google Drive file and the OneDrive copy. Each has
 * its own way of going wrong — a domain that was not rebuilt, a raw URL still
 * serving its CDN copy, a Drive file uploaded without the public permission (so
 * the download is a sign-in page), a OneDrive link answering its bot filter
 * with HTML. Every one of those still returns HTTP 200, so status codes prove
 * nothing.
 *
 * This downloads all four and compares the bytes. It fails when a host cannot
 * be read, when a body is not a shell script, when the sizes differ or when the
 * SHA-256 digests differ.
 *
 * It also downloads the primary source archive from `DEFAULT_SOURCE_URL` in
 * `install.sh` and every backup in `BACKUP_SOURCE_URLS` (GitHub release asset,
 * Google Drive file, OneDrive copy). Each file has to match the archive
 * `SOURCE_SHA256` pins: a tarball built from a newer tree still answers 200,
 * and the installer refuses it as "not the release this installer ships".
 *
 * Finally it checks both GitHub-hosted copies of `version.json` (the panel
 * repository's release feed and the installer repository's backup) and proves
 * they name the version this tree carries.
 *
 * OneDrive needs two requests: the share page sets a session cookie, and only a
 * second request carrying it (`?download=1`) returns the file. Without the jar
 * the "download" is a 36 KB HTML page that still answers 200 — which is exactly
 * the failure this script is meant to catch, so the jar is part of the check.
 *
 *   npm run verify:hosts
 *   npm run verify:hosts -- --timeout 120000
 *
 * Overrides: ONAIR_URL, GITHUB_URL, DRIVE_URL, ONEDRIVE_URL, SOURCE_URL.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const VERIFIER_UA = "letsstreamit-verify-hosts";

let checks = 0;
let failures = 0;

function check(name: string, ok: boolean, detail?: unknown): void {
  checks += 1;
  if (ok) console.log(`  PASS  ${name}`);
  else {
    failures += 1;
    console.log(
      `  FAIL  ${name}${detail === undefined ? "" : `  ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`
    );
  }
}

function section(title: string): void {
  console.log(`\n${title}`);
}

/** The installer script, whose HEADER lists the hosts this check must reach. */
function readInstaller(): string {
  const file = path.join(process.cwd(), "public", "install.sh");
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
}

function scriptValue(text: string, name: string): string {
  return new RegExp(`^${name}="([^"]*)"$`, "m").exec(text)?.[1] ?? "";
}

function scriptList(text: string, name: string): string[] {
  const block = new RegExp(`^${name}="([\\s\\S]*?)"$`, "m").exec(text)?.[1] ?? "";
  return block
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("https://"));
}

/** The digest `public/install.sh` pins for the release archive, if it pins one. */
function pinnedArchiveSha(text: string): string {
  return (
    /^SOURCE_SHA256="\$\{SOURCE_SHA256:-([0-9a-f]{64})\}"/m.exec(text)?.[1] ??
    /^SOURCE_SHA256="([0-9a-f]{64})"/m.exec(text)?.[1] ??
    ""
  );
}

function oneDriveDownloadUrl(raw: string): string {
  const url = new URL(raw);
  if (!url.searchParams.has("download")) url.searchParams.set("download", "1");
  return url.toString();
}

function oneDriveShareUrl(raw: string): string {
  const url = new URL(raw);
  url.searchParams.delete("download");
  return url.toString();
}

function isOneDrive(raw: string): boolean {
  try {
    const host = new URL(raw).hostname.toLowerCase();
    return (
      host === "1drv.ms" ||
      host.endsWith(".1drv.ms") ||
      host === "onedrive.live.com" ||
      host.endsWith(".onedrive.live.com")
    );
  } catch {
    return false;
  }
}

interface Host {
  name: string;
  url: string;
  /** OneDrive answers a non-browser agent with its block page. */
  browserAgent?: boolean;
  /** A page to load first so the host hands out the cookie its download needs. */
  warmupUrl?: string;
  timeoutMs?: number;
}

interface Fetched {
  name: string;
  url: string;
  status: number;
  bytes: number;
  sha256: string;
  looksLikeScript: boolean;
  elapsedMs: number;
  error: string;
}

function storeCookies(headers: Headers, jar: string[]): void {
  const read = (headers as unknown as { getSetCookie?: () => string[] }).getSetCookie;
  const list = typeof read === "function" ? read.call(headers) : [];
  for (const raw of list) {
    const pair = raw.split(";")[0]?.trim() ?? "";
    if (pair.includes("=") && !jar.includes(pair)) jar.push(pair);
  }
}

/**
 * Follows redirects by hand so the cookie jar is carried across hops, the way
 * `curl -L -c jar -b jar` does.
 */
async function request(
  url: string,
  agent: string,
  jar: string[],
  timeoutMs: number
): Promise<{ status: number; body: Buffer; finalUrl: string }> {
  let current = url;
  for (let hop = 0; hop < 10; hop += 1) {
    const response = await fetch(current, {
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        "user-agent": agent,
        accept: "*/*",
        ...(jar.length > 0 ? { cookie: jar.join("; ") } : {}),
      },
    });
    storeCookies(response.headers, jar);
    const location = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && location) {
      current = new URL(location, current).toString();
      continue;
    }
    return { status: response.status, body: Buffer.from(await response.arrayBuffer()), finalUrl: current };
  }
  throw new Error("too many redirects");
}

function hostFor(name: string, rawUrl: string, override?: string): Host {
  const url = override?.trim() || rawUrl;
  if (isOneDrive(url)) {
    return {
      name,
      url: oneDriveDownloadUrl(url),
      warmupUrl: oneDriveShareUrl(url),
      browserAgent: true,
    };
  }
  return { name, url };
}

async function fetchHost(host: Host, defaultTimeoutMs: number): Promise<Fetched> {
  const started = Date.now();
  const timeoutMs = host.timeoutMs ?? defaultTimeoutMs;
  const agent = host.browserAgent ? BROWSER_UA : VERIFIER_UA;
  const jar: string[] = [];
  const base: Fetched = {
    name: host.name,
    url: host.url,
    status: 0,
    bytes: 0,
    sha256: "",
    looksLikeScript: false,
    elapsedMs: 0,
    error: "",
  };
  try {
    if (host.warmupUrl) await request(host.warmupUrl, agent, jar, timeoutMs);
    const { status, body } = await request(host.url, agent, jar, timeoutMs);
    const head = body.subarray(0, 200).toString("utf8");
    return {
      ...base,
      status,
      bytes: body.length,
      sha256: createHash("sha256").update(body).digest("hex"),
      looksLikeScript: head.startsWith("#!") || body.includes("SCRIPT_RELEASE="),
      elapsedMs: Date.now() - started,
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { ...base, elapsedMs: Date.now() - started, error: reason };
  }
}

async function main(): Promise<void> {
  let timeoutMs = 60_000;
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      console.log("usage: npm run verify:hosts -- [--timeout MS]");
      return;
    }
    if (arg === "--timeout") {
      const value = Number(argv[i + 1] ?? "");
      i += 1;
      if (!Number.isFinite(value) || value <= 0) throw new Error("--timeout needs milliseconds");
      timeoutMs = value;
      continue;
    }
    throw new Error(`unknown argument: ${arg}`);
  }

  const installer = readInstaller();
  const installPrimary = scriptValue(installer, "INSTALL_URL");
  const installBackups = scriptList(installer, "BACKUP_INSTALL_URLS");
  const installNames = ["onair", "github", "drive", "onedrive"];
  const installOverrides: Record<string, string | undefined> = {
    onair: process.env.ONAIR_URL,
    github: process.env.GITHUB_URL,
    drive: process.env.DRIVE_URL,
    onedrive: process.env.ONEDRIVE_URL,
  };
  const installTargets = [installPrimary, ...installBackups].map((url, index) => {
    const name = installNames[index] ?? `backup${index}`;
    return hostFor(name, url, installOverrides[name]);
  });

  console.log(`Fetching install.sh from ${installTargets.length} hosts (timeout ${timeoutMs} ms each)`);
  const results = await Promise.all(installTargets.map((host) => fetchHost(host, timeoutMs)));

  section("Installer hosts");
  check(
    "the installer lists the onair primary and three backup installers",
    results.length === 4 && results[0]?.url === "https://onair.letsstreamit.com/install.sh",
    installTargets.map((host) => host.url)
  );
  for (const result of results) {
    check(
      `${result.name} answered with 200 and a body`,
      !result.error && result.status === 200 && result.bytes > 0,
      result.error || `HTTP ${result.status}, ${result.bytes} bytes`
    );
    if (result.error) continue;
    check(
      `${result.name} served a shell script, not an HTML page`,
      result.looksLikeScript,
      `${result.bytes} bytes, sha256 ${result.sha256.slice(0, 12)}…`
    );
  }

  section("Identical installer bytes");
  const readable = results.filter(
    (result) => !result.error && result.status === 200 && result.bytes > 0 && result.looksLikeScript
  );
  const digests = new Set(readable.map((result) => result.sha256));
  const sizes = new Set(readable.map((result) => result.bytes));
  check(
    "every readable host served the same size",
    readable.length === results.length && sizes.size === 1,
    readable.map((result) => `${result.name}: ${result.bytes}`)
  );
  check(
    "every readable host served the same SHA-256",
    readable.length === results.length && digests.size === 1,
    [...digests].map((digest) => `${digest.slice(0, 12)}…`)
  );
  if (digests.size === 1 && sizes.size === 1 && readable.length > 0) {
    console.log(`  INFO  ${[...sizes][0]} bytes, sha256 ${[...digests][0]}`);
  }

  section("Installer against the working tree");
  const localPath = path.join(process.cwd(), "public", "install.sh");
  const localDigest = fs.existsSync(localPath)
    ? createHash("sha256").update(fs.readFileSync(localPath)).digest("hex")
    : "";
  if (!localDigest) {
    console.log("  INFO  public/install.sh is not here; skipping the local comparison");
  } else {
    const published = digests.size === 1 ? [...digests][0] : "";
    check(
      "the hosts match public/install.sh",
      readable.length === results.length && published === localDigest,
      `hosts ${published.slice(0, 12)}…, local ${localDigest.slice(0, 12)}…`
    );
  }

  section("Source archives");
  const pin = pinnedArchiveSha(installer);
  const primarySource = process.env.SOURCE_URL?.trim() || scriptValue(installer, "DEFAULT_SOURCE_URL");
  const backupSources = scriptList(installer, "BACKUP_SOURCE_URLS");
  const backupNames = ["github", "drive", "onedrive"];
  const sourceTargets = [
    hostFor("onair", primarySource),
    ...backupSources.map((url, index) => hostFor(backupNames[index] ?? `backup${index}`, url)),
  ];
  check(
    "the installer lists the onair primary and three backup source archives",
    sourceTargets.length === 4 && sourceTargets[0]?.url === "https://onair.letsstreamit.com/source" &&
      Boolean(pin),
    sourceTargets.map((host) => host.url)
  );
  console.log(`Fetching source archive from ${sourceTargets.length} hosts (timeout ${Math.max(timeoutMs, 120_000)} ms each)`);
  const sourceResults = await Promise.all(
    sourceTargets.map((host) => fetchHost(host, Math.max(timeoutMs, 120_000)))
  );
  for (const result of sourceResults) {
    check(
      `${result.name} source answered with 200 and a body`,
      !result.error && result.status === 200 && result.bytes > 0,
      result.error || `HTTP ${result.status}, ${result.bytes} bytes`
    );
    if (result.error) continue;
    check(
      `${result.name} source matches the installer's pin`,
      Boolean(pin) && result.sha256 === pin,
      `archive ${result.sha256.slice(0, 12)}… (${result.bytes} bytes), pin ${pin.slice(0, 12)}…`
    );
  }
  const readableSources = sourceResults.filter(
    (result) => !result.error && result.status === 200 && result.bytes > 0
  );
  const sourceDigests = new Set(readableSources.map((result) => result.sha256));
  const sourceSizes = new Set(readableSources.map((result) => result.bytes));
  check(
    "every readable source host served the same bytes",
    readableSources.length === sourceResults.length &&
      sourceDigests.size === 1 &&
      sourceSizes.size === 1,
    readableSources.map((result) => `${result.name}: ${result.bytes} ${result.sha256.slice(0, 12)}…`)
  );

  section("Release feed on GitHub");
  const localFeedPath = path.join(process.cwd(), "version.json");
  let localFeed: { version?: string; notes?: string } = {};
  try {
    localFeed = JSON.parse(fs.readFileSync(localFeedPath, "utf8")) as { version?: string; notes?: string };
  } catch {
    localFeed = {};
  }
  const feedUrls = [
    "https://raw.githubusercontent.com/uk-mikey/letsstreamit-panel/main/version.json",
    "https://raw.githubusercontent.com/uk-mikey/letsstreamit-installer/main/version.json",
  ];
  for (const feedUrl of feedUrls) {
    try {
      const { status, body } = await request(feedUrl, VERIFIER_UA, [], timeoutMs);
      const feed = JSON.parse(body.toString("utf8")) as { version?: string; notes?: string };
      check(
        `${feedUrl} answered with 200 and a version`,
        status === 200 && typeof feed.version === "string" && feed.version.length > 0,
        `HTTP ${status}, ${body.length} bytes`
      );
      check(
        `${feedUrl} names this release`,
        feed.version === localFeed.version && typeof feed.notes === "string" && feed.notes.length > 0,
        { remote: feed.version ?? null, local: localFeed.version ?? null }
      );
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      check(`${feedUrl} answered with 200 and a version`, false, reason);
    }
  }

  console.log("\nPer-host detail");
  for (const [label, list] of [
    ["install", results],
    ["source", sourceResults],
  ] as const) {
    for (const result of list) {
      const state = result.error ? `error: ${result.error}` : `HTTP ${result.status}`;
      console.log(
        `  ${label.padEnd(8)} ${result.name.padEnd(9)} ${String(result.bytes).padStart(8)} bytes  ${(result.sha256 || "-").slice(0, 16)}  ${state}  ${result.elapsedMs} ms`
      );
      console.log(`  ${" ".repeat(18)} ${result.url}`);
    }
  }

  console.log(`\n${checks} checks · ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
  if (failures !== 0) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(`verify:hosts failed: ${(error as Error).message}`);
  process.exit(1);
});
