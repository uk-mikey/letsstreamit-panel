#!/usr/bin/env tsx
/**
 * Release preflight · the archive, its embedded installer and the published pin.
 *
 * An archive cannot contain its own sha256, so the copy of `install.sh` inside
 * the tarball carries `SOURCE_SHA256=skip`; the published installers carry the
 * real digest. That leaves one failure mode no ordinary installer check sees:
 * the archive is built, the pin is left on the previous release, and the
 * embedded installer then refuses the very archive it travels in.
 *
 * This check builds the release archive from the current tree, lifts the
 * version/checksum guards out of both the embedded and the published installer
 * and runs them against that archive, then requires all three local installer
 * copies and the live primary installer (INSTALL_URL, onair.letsstreamit.com) to
 * pin the same bytes before the archive is written for publishing. For a
 * raw.githubusercontent.com URL it reads the repository content through the
 * GitHub contents API, because raw's CDN can serve a five-minute-old copy right
 * after an upload.
 *
 * Archive mtimes are normalized and the embedded copy always drops the pin, so
 * writing the pin does not change the archive bytes. The default run is
 * read-only: on changed sources it reports the new digest and fails while the
 * pin is stale. `--write-pin` writes that digest into all three local
 * installers and rebuilds. When the digest changes, upload the new install.sh to
 * onair.letsstreamit.com and letsstreamit-installer/install.sh to the GitHub
 * backup repo, then run the read-only check again so the primary is proved to
 * pin the same digest before the archive is written. Either way the archive is
 * written only after every check passes.
 *
 *   npm run verify:release
 *   npm run verify:release -- --write-pin
 *   npm run verify:release -- --write-pin --out /tmp/letsstreamit-release.tar.gz
 *   GITHUB_BACKUP_INSTALLER_URL=http://127.0.0.1:8080/install.sh npm run verify:release
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = process.cwd();
const RELEASE_MTIME = new Date("2026-01-01T00:00:00Z");
const SKIP_NOTE = [
  "# This copy ships inside the source archive, which cannot contain its own",
  "# digest. The published install.sh carries the strict archive digest; this",
  "# embedded copy only checks a hash the caller supplies explicitly.",
].join("\n");
const PIN_LINE = /^SOURCE_SHA256="\$\{SOURCE_SHA256:-([^}"]*)\}"$/m;
const STRICT_PIN_LINE = /^SOURCE_SHA256="\$\{SOURCE_SHA256:-([0-9a-f]{64})\}"$/m;
const COPY_SKIP = new Set([
  "node_modules",
  ".next",
  ".git",
  ".data",
  "isolate",
  ".backup-staging",
  "artifacts",
  ".release-assets",
  "build",
  "out",
  "dist",
  "coverage",
  ".open-next",
  ".wrangler",
  ".vercel",
  "freebuff-sites-build",
]);
const PIN_FILES = [
  "public/install.sh",
  "letsstreamit-installer/install.sh",
  "isolate/public/install.sh",
] as const;
const DEFAULT_INSTALLER_URL = "https://onair.letsstreamit.com/install.sh";
const GITHUB_TIMEOUT_MS = 20_000;
const GUARD_FUNCTIONS = [
  "json_string",
  "first_dotted",
  "version_newer",
  "archive_version",
  "file_sha256",
  "check_archive_sha",
  "check_archive_version",
];

let checks = 0;
let failures = 0;

function check(name: string, ok: boolean, detail?: unknown): void {
  checks += 1;
  if (ok) {
    console.log(`  PASS  ${name}`);
  } else {
    failures += 1;
    console.log(`  FAIL  ${name}${detail === undefined ? "" : `  ${JSON.stringify(detail)}`}`);
  }
}

function section(title: string): void {
  console.log(`\n${title}`);
}

function value(source: string, name: string): string {
  return new RegExp(`^${name}="([^"]*)"$`, "m").exec(source)?.[1] ?? "";
}

function values(source: string, name: string): string[] {
  const block = new RegExp(`^${name}="([\\s\\S]*?)"$`, "m").exec(source)?.[1] ?? "";
  return block
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("https://"));
}

function shellQuote(text: string): string {
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

function sha256(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

interface RemoteInstaller {
  ok: boolean;
  bytes: number;
  pin: string;
  detail: string;
}

function githubContentsUrl(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl);
    if (url.hostname !== "raw.githubusercontent.com") return null;
    const [owner, repo, branch, ...file] = url.pathname.split("/").filter(Boolean);
    if (!owner || !repo || !branch || file.length === 0) return null;
    return `https://api.github.com/repos/${owner}/${repo}/contents/${file.join("/")}?ref=${encodeURIComponent(branch)}`;
  } catch {
    return null;
  }
}

async function fetchRemoteInstaller(url: string): Promise<RemoteInstaller> {
  const apiUrl = githubContentsUrl(url);
  const candidates: Array<{ url: string; accept: string; source: string }> = [];
  if (apiUrl) {
    candidates.push({ url: apiUrl, accept: "application/vnd.github.raw+json", source: "GitHub contents API" });
  }
  // A per-run query value avoids a cached copy for a non-GitHub mirror.
  const direct = new URL(url);
  direct.searchParams.set("release_check", String(Date.now()));
  candidates.push({ url: direct.toString(), accept: "*/*", source: "backup URL" });

  let lastError = "no response";
  for (const candidate of candidates) {
    try {
      const requestUrl = new URL(candidate.url);
      requestUrl.searchParams.set("release_check", String(Date.now()));
      const response = await fetch(requestUrl, {
        cache: "no-store",
        signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
        headers: {
          "user-agent": "letsstreamit-verify-release",
          "cache-control": "no-cache",
          accept: candidate.accept,
        },
      });
      const text = await response.text();
      const bytes = Buffer.byteLength(text);
      if (!response.ok) {
        lastError = `${candidate.source}: HTTP ${response.status}, ${bytes} bytes`;
        continue;
      }
      return {
        ok: true,
        bytes,
        pin: STRICT_PIN_LINE.exec(text)?.[1] ?? "",
        detail: `${candidate.source}: HTTP ${response.status}, ${bytes} bytes`,
      };
    } catch (error) {
      lastError = `${candidate.source}: ${error instanceof Error ? error.message : String(error)}`;
    }
  }
  return { ok: false, bytes: 0, pin: "", detail: lastError };
}

function functionSource(source: string, name: string): string {
  const start = source.indexOf(`${name}() {`);
  if (start === -1) return "";
  const lineEnd = source.indexOf("\n", start);
  if (lineEnd === -1) return "";
  const firstLine = source.slice(start, lineEnd);
  if (firstLine.trimEnd().endsWith("}")) return firstLine;
  const end = source.indexOf("\n}\n", start);
  return end === -1 ? "" : source.slice(start, end + 2);
}

function extract(archive: string, entry: string): string {
  return execFileSync("tar", ["-xOzf", archive, entry], {
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
  });
}

function embeddedInstaller(published: string): string {
  const strict = STRICT_PIN_LINE.exec(published);
  if (!strict) {
    throw new Error("public/install.sh has no 64-hex SOURCE_SHA256 default to replace");
  }
  return published.replace(strict[0], `${SKIP_NOTE}\nSOURCE_SHA256="\${SOURCE_SHA256:-skip}"`);
}

function pinned(source: string, digest: string, file: string): string {
  const line = PIN_LINE.exec(source);
  if (!line) throw new Error(`${file} has no SOURCE_SHA256 default line to update`);
  return source.replace(line[0], `SOURCE_SHA256="\${SOURCE_SHA256:-${digest}}"`);
}

function writePins(digest: string): string[] {
  const changed: string[] = [];
  for (const file of PIN_FILES) {
    const full = path.join(root, file);
    if (!fs.existsSync(full)) throw new Error(`${file} is missing`);
    const before = fs.readFileSync(full, "utf8");
    if (STRICT_PIN_LINE.exec(before)?.[1] === digest) continue;
    fs.writeFileSync(full, pinned(before, digest, file));
    changed.push(file);
  }
  return changed;
}

function copyTree(destination: string): void {
  fs.mkdirSync(destination, { recursive: true });
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const name = entry.name;
    if (COPY_SKIP.has(name) || name.startsWith(".env")) continue;
    fs.cpSync(path.join(root, name), path.join(destination, name), {
      recursive: true,
      preserveTimestamps: true,
      filter: (source) => {
        const relative = path.relative(root, source);
        if (relative === path.join("public", "source.tar.gz")) return false;
        return !path.basename(relative).startsWith(".env");
      },
    });
  }
}

function normalizeMtimes(directory: string): void {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) normalizeMtimes(target);
    if (!entry.isSymbolicLink()) fs.utimesSync(target, RELEASE_MTIME, RELEASE_MTIME);
  }
  fs.utimesSync(directory, RELEASE_MTIME, RELEASE_MTIME);
}

function guardHarness(
  source: string,
  pin: string,
  release: string,
  archive: string,
  work: string,
  label: string
): { ok: boolean; detail: string } {
  const missing = GUARD_FUNCTIONS.filter((name) => !functionSource(source, name));
  if (missing.length > 0) return { ok: false, detail: `missing ${missing.join(", ")}` };

  const app = fs.mkdtempSync(path.join(work, `${label}-app-`));
  const script = path.join(work, `${label}.sh`);
  const functions = GUARD_FUNCTIONS.map((name) => functionSource(source, name)).join("\n\n");
  fs.writeFileSync(
    script,
    [
      "set -eu",
      `SCRIPT_RELEASE=${shellQuote(release)}`,
      `SOURCE_SHA256=${shellQuote(pin)}`,
      "SOURCE_SHA256_GIVEN=0",
      "SOURCE_GIVEN=0",
      "DRY_RUN=0",
      `APP_DIR=${shellQuote(app)}`,
      `ARCHIVE=${shellQuote(archive)}`,
      'info() { printf "INFO %s\\n" "$*"; }',
      'warn() { printf "WARN %s\\n" "$*" >&2; }',
      functions,
      'check_archive_sha "$ARCHIVE" "release preflight"',
      'check_archive_version "$ARCHIVE" "release preflight"',
      'printf "ACCEPTED\\n"',
      "",
    ].join("\n")
  );

  try {
    const output = execFileSync("sh", [script], { encoding: "utf8", stdio: "pipe" });
    return { ok: output.includes("ACCEPTED"), detail: output.trim() };
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string };
    return { ok: false, detail: `${failure.stdout ?? ""}${failure.stderr ?? ""}`.trim() };
  }
}

async function main(): Promise<void> {
  let outArg = "";
  let writePin = false;
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      console.log("usage: npm run verify:release -- [--write-pin] [--out PATH]");
      return;
    }
    if (arg === "--write-pin") {
      writePin = true;
      continue;
    }
    if (arg === "--out") {
      outArg = argv[i + 1] ?? "";
      i += 1;
      if (!outArg) throw new Error("--out needs a path");
      continue;
    }
    throw new Error(`unknown argument: ${arg}`);
  }

  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as {
    version?: string;
  };
  const release = pkg.version ?? "";
  const publicPath = path.join(root, "public", "install.sh");
  let publicInstaller = fs.readFileSync(publicPath, "utf8");
  const sourceUrl = value(publicInstaller, "DEFAULT_SOURCE_URL");
  const backupSources = values(publicInstaller, "BACKUP_SOURCE_URLS");
  const githubSource =
    backupSources.find((url) =>
      /^https:\/\/github\.com\/uk-mikey\/letsstreamit-panel\/releases\/download\//.test(url)
    ) ?? "";
  const archiveName = githubSource
    ? decodeURIComponent(new URL(githubSource).pathname.split("/").pop() ?? "")
    : "";
  if (!release) throw new Error("package.json has no version");
  if (!archiveName) throw new Error("public/install.sh has no GitHub release archive URL in BACKUP_SOURCE_URLS");

  const work = fs.mkdtempSync(path.join(os.tmpdir(), "lss-release-"));
  try {
    interface Built {
      archive: string;
      bytes: Buffer;
      digest: string;
    }

    const tsx = path.join(root, "node_modules", "tsx", "dist", "cli.mjs");
    if (!fs.existsSync(tsx)) throw new Error("tsx is missing; run npm install first");

    function build(index: number): Built {
      const tree = path.join(work, `tree-${index}`);
      copyTree(tree);
      fs.writeFileSync(path.join(tree, "public", "install.sh"), embeddedInstaller(publicInstaller));
      normalizeMtimes(tree);
      try {
        execFileSync(process.execPath, [tsx, path.join(tree, "scripts", "build-source-archive.ts")], {
          cwd: tree,
          stdio: "pipe",
          encoding: "utf8",
        });
      } catch (error) {
        const failure = error as { stdout?: string; stderr?: string };
        throw new Error(
          `archive build failed: ${`${failure.stdout ?? ""}${failure.stderr ?? ""}`.trim() || "no output"}`
        );
      }
      const bytes = fs.readFileSync(path.join(tree, "public", "source.tar.gz"));
      const archive = path.join(work, `${index}-${archiveName}`);
      fs.writeFileSync(archive, bytes);
      return { archive, bytes, digest: sha256(bytes) };
    }

    let result = build(0);
    if (writePin) {
      for (let pass = 1; pass <= 3; pass += 1) {
        const changed = writePins(result.digest);
        if (changed.length === 0) break;
        console.log(`  WROTE SOURCE_SHA256=${result.digest} to ${changed.join(", ")}`);
        publicInstaller = fs.readFileSync(publicPath, "utf8");
        result = build(pass);
      }
    }

    const built = result.bytes;
    const candidate = result.archive;
    const digest = result.digest;
    const size = built.length;

    section("Release archive");
    check(`package.json version is ${release}`, release === value(publicInstaller, "SCRIPT_RELEASE"), {
      package: release,
      installer: value(publicInstaller, "SCRIPT_RELEASE"),
    });
    let archiveVersion = "";
    try {
      archiveVersion = JSON.parse(extract(candidate, "package.json")).version ?? "";
    } catch {
      archiveVersion = "";
    }
    check(`the archive's package.json says ${release}`, archiveVersion === release, archiveVersion);
    check(
      "the primary source is the onair /source archive",
      sourceUrl === "https://onair.letsstreamit.com/source",
      sourceUrl
    );
    check(
      `a backup source names ${archiveName}`,
      Boolean(githubSource) && githubSource.endsWith(`/${archiveName}`),
      githubSource
    );
    console.log(`  INFO  ${size} bytes, sha256 ${digest}`);

    section("Release feed");
    const panelFeedPath = path.join(root, "version.json");
    const installerFeedPath = path.join(root, "letsstreamit-installer", "version.json");
    let panelFeed: { version?: unknown; notes?: unknown; url?: unknown } = {};
    try {
      panelFeed = JSON.parse(fs.readFileSync(panelFeedPath, "utf8"));
    } catch {
      panelFeed = {};
    }
    check(`version.json exists and says ${release}`, panelFeed.version === release, panelFeed.version);
    check(
      "version.json carries release notes",
      typeof panelFeed.notes === "string" && panelFeed.notes.trim().length > 0,
      panelFeed.notes
    );
    check(
      "version.json links to this release page",
      panelFeed.url === `https://github.com/uk-mikey/letsstreamit-panel/releases/tag/v${release}`,
      panelFeed.url
    );
    check(
      "letsstreamit-installer/version.json is the same document",
      fs.existsSync(installerFeedPath) &&
        fs.existsSync(panelFeedPath) &&
        fs.readFileSync(installerFeedPath, "utf8").trim() === fs.readFileSync(panelFeedPath, "utf8").trim()
    );

    const embedded = extract(candidate, "public/install.sh");
    section("Embedded installer");
    check("the archive contains public/install.sh", embedded.length > 0);
    check("the embedded installer parses", (() => {
      const file = path.join(work, "embedded-install.sh");
      fs.writeFileSync(file, embedded);
      try {
        execFileSync("bash", ["-n", file], { stdio: "pipe" });
        return true;
      } catch {
        return false;
      }
    })());
    check(
      `the embedded installer ships ${release}`,
      value(embedded, "SCRIPT_RELEASE") === release,
      value(embedded, "SCRIPT_RELEASE")
    );
    check(
      "the embedded installer does not pin its own impossible digest",
      PIN_LINE.exec(embedded)?.[1] === "skip",
      PIN_LINE.exec(embedded)?.[1]
    );
    check(
      "the embedded installer keeps the release source URL",
      value(embedded, "DEFAULT_SOURCE_URL") === sourceUrl,
      value(embedded, "DEFAULT_SOURCE_URL")
    );
    const embeddedGuard = guardHarness(embedded, "skip", release, candidate, work, "embedded");
    check("the embedded installer accepts this archive", embeddedGuard.ok, embeddedGuard.detail);

    section("Published installer");
    const publishedPin = STRICT_PIN_LINE.exec(publicInstaller)?.[1] ?? "";
    check("the published installer pins a 64-hex digest", /^[0-9a-f]{64}$/.test(publishedPin), publishedPin);
    check(
      "the published installer pins this archive's sha256",
      publishedPin === digest,
      { pinned: publishedPin, built: digest }
    );
    const publishedGuard = guardHarness(
      publicInstaller,
      publishedPin,
      release,
      candidate,
      work,
      "published"
    );
    check("the published installer accepts this archive", publishedGuard.ok, publishedGuard.detail);

    for (const file of PIN_FILES.slice(1)) {
      const full = path.join(root, file);
      const text = fs.existsSync(full) ? fs.readFileSync(full, "utf8") : "";
      check(`${file} is byte-identical to public/install.sh`, text === publicInstaller, {
        exists: Boolean(text),
      });
      check(
        `${file} pins this archive's sha256`,
        STRICT_PIN_LINE.exec(text)?.[1] === digest,
        STRICT_PIN_LINE.exec(text)?.[1]
      );
    }

    section("Published installer");
    const backupUrl =
      process.env.ONAIR_URL?.trim() ||
      process.env.GITHUB_BACKUP_INSTALLER_URL?.trim() ||
      process.env.GITHUB_URL?.trim() ||
      value(publicInstaller, "INSTALL_URL") ||
      DEFAULT_INSTALLER_URL;
    const backup = await fetchRemoteInstaller(backupUrl);
    check(
      "the primary installer answered with 200 and a body",
      backup.ok && backup.bytes > 0,
      { url: backupUrl, detail: backup.detail }
    );
    check(
      "the primary installer pins a 64-hex archive digest",
      /^[0-9a-f]{64}$/.test(backup.pin),
      { url: backupUrl, pinned: backup.pin || "(none)", detail: backup.detail }
    );
    check(
      "the primary installer pins this archive's sha256",
      backup.pin === digest,
      { url: backupUrl, pinned: backup.pin || "(none)", built: digest }
    );

    if (failures === 0) {
      const out = path.resolve(root, outArg || path.join(".backup-staging", archiveName));
      fs.mkdirSync(path.dirname(out), { recursive: true });
      const partial = `${out}.tmp-${process.pid}`;
      fs.writeFileSync(partial, built);
      fs.renameSync(partial, out);
      console.log(`\nVerified archive written to ${path.relative(root, out)}`);
    } else {
      console.log("\nNo archive was written; fix the failures above and run the check again.");
      if (publishedPin !== digest) {
        console.log(
          `Run with --write-pin to set SOURCE_SHA256=${digest} in ${PIN_FILES.join(", ")}.`
        );
      }
      if (backup.pin !== digest) {
        console.log(
          `The installer at ${backupUrl} must pin ${digest} before publishing. Upload install.sh to onair.letsstreamit.com and letsstreamit-installer/install.sh to GitHub, then run verify:release again.`
        );
      }
    }

    console.log(`\n${checks} checks · ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
    console.log(`sha256 ${digest}`);
    if (failures !== 0) process.exitCode = 1;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

main().catch((error: unknown) => {
  console.error(`release preflight failed: ${(error as Error).message}`);
  process.exit(1);
});
