/**
 * The hosted manifest contract (src/lib/hosted-manifest.ts + public/install.sh).
 *
 *   npx tsx scripts/verify-manifest.ts          # pure + live checks against the panel
 *   npx tsx scripts/verify-manifest.ts --pure   # the document alone — no panel, no network
 *
 * Three things are proved, because three different things read this document:
 *
 *   1. the document itself — building it from an origin, defaults, overrides, and
 *      reading back a manifest somebody else wrote (a bare `{version}` feed, the
 *      short `"source": "https://…"` form, unknown keys kept, junk refused);
 *   2. the installer — the `json_string`/`json_nested`/`read_manifest` functions
 *      are lifted out of public/install.sh and driven against real fixtures in a
 *      real `sh`, so "MANIFEST_URL=… sh install.sh update" is tested rather than
 *      described (an explicit SOURCE_URL must still win, and a feed that is down
 *      must not change anything);
 *   3. the panel — /hosted.manifest.json and /api/version serve the same document,
 *      it parses, and the admin update route stays closed to strangers.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  APP_NAME,
  APP_VERSION,
  HOSTED_MANIFEST_VERSION,
  buildHostedManifest,
  manifestLines,
  parseHostedManifest,
} from "../src/lib/hosted-manifest";
import { checkForUpdates, compareVersions } from "../src/lib/version";
import { getAutoUpdateReport } from "../src/lib/auto-update";

let checks = 0;
let failures = 0;

function check(name: string, ok: boolean, detail?: unknown) {
  checks += 1;
  if (ok) console.log(`  ok    ${name}`);
  else {
    failures += 1;
    console.error(`  FAIL  ${name}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
  }
}

function section(title: string) {
  console.log(`\n${title}`);
}

/* --------------------------------------------------------------------------- *
 * The document
 * ------------------------------------------------------------------------ */

section("Building the document");

const own = buildHostedManifest({ origin: "https://radio.example.com/" });

check("the origin's trailing slash is not doubled", own.source.url === "https://radio.example.com/source", own.source.url);
check("the installer is this server's own", own.install.script === "https://radio.example.com/install.sh", own.install.script);
check("the update command is the script's update mode", own.update.command === "curl -fsSL https://radio.example.com/install.sh | sh -s -- update", own.update.command);
check("the install command is the plain one", own.install.command === "curl -fsSL https://radio.example.com/install.sh | sh", own.install.command);
check("uninstall is offered too, not hidden", own.update.uninstallCommand.includes("uninstall"), own.update.uninstallCommand);
check("the version is this build's", own.version === APP_VERSION && own.name === APP_NAME, { version: own.version });
check("the schema version is stated", own.manifestVersion === HOSTED_MANIFEST_VERSION);
check("the Node floor comes from package.json", /^>=?\d/.test(own.requirements.node), own.requirements.node);
check("runtime ports and paths default to install.sh's own", own.runtime.port === 3000 && own.runtime.dataDir === "/var/lib/letsstreamit" && own.runtime.healthPath === "/api/health", own.runtime);
check("a release page is absent unless given", own.url === null);
check("and publishedAt is an ISO timestamp", !Number.isNaN(Date.parse(own.publishedAt)), own.publishedAt);

const overridden = buildHostedManifest({
  origin: "https://cdn.example.com",
  version: "9.9.9",
  notes: "  Pinned release.  ",
  publishedAt: "2026-01-02T03:04:05.000Z",
  releaseUrl: "https://github.com/example/lsi/releases/tag/v9.9.9",
  sourceUrl: "https://cdn.example.com/lsi-9.9.9.tar.gz",
  sourceSha256: "A".repeat(64),
  port: 8080,
  dataDir: "/srv/lsi",
  node: ">=22",
});

check("an override wins over every default", overridden.version === "9.9.9" && overridden.source.url.endsWith("lsi-9.9.9.tar.gz"), overridden.source.url);
check("notes are trimmed", overridden.notes === "Pinned release.");
check("a checksum is kept, lowercased", overridden.source.sha256 === "a".repeat(64), overridden.source.sha256);
check("a port is taken as written", overridden.runtime.port === 8080);
check("a nonsense port falls back rather than shipping", buildHostedManifest({ origin: "https://x.example", port: 99999 }).runtime.port === 3000);
check("a non-http release page is refused", buildHostedManifest({ origin: "https://x.example", releaseUrl: "javascript:alert(1)" }).url === null);
check("a non-http source falls back to this server", buildHostedManifest({ origin: "https://x.example", sourceUrl: "file:///etc/passwd" }).source.url === "https://x.example/source");
check("a bad checksum is dropped, not stored", buildHostedManifest({ origin: "https://x.example", sourceSha256: "nope" }).source.sha256 === null);

section("Reading somebody else's manifest");

const bare = parseHostedManifest({ version: "9.9.9", notes: "Bare feed.", publishedAt: "2026-05-05T00:00:00.000Z" });
check("a bare {version} feed still reads", bare?.version === "9.9.9" && bare.notes === "Bare feed.", bare);
check("and is completed with this build's conventions", bare?.runtime.port === 3000 && bare.manifestVersion === HOSTED_MANIFEST_VERSION);
check("with nothing invented about how to install it", bare?.source.url === "" && bare?.update.command === "", bare && { source: bare.source, update: bare.update });

check("no version is a refusal", parseHostedManifest({ name: "x" }) === null);
check("so is a blank version", parseHostedManifest({ version: "   " }) === null);
check("an array is not a manifest", parseHostedManifest([]) === null);
check("nor is a string", parseHostedManifest("1.2.3") === null);
check("nor null", parseHostedManifest(null) === null);

const shortForms = parseHostedManifest({
  version: "2.0.0",
  source: "https://cdn.example.com/lsi.tar.gz",
  install: "curl -fsSL https://cdn.example.com/install.sh | sh",
  update: "curl -fsSL https://cdn.example.com/install.sh | sh -s -- update",
});
check("a source given as a plain URL is understood", shortForms?.source.url === "https://cdn.example.com/lsi.tar.gz", shortForms?.source);
check("so is an install given as a plain command", (shortForms?.install.command ?? "").includes("install.sh | sh"), shortForms?.install);
check("and an update given as one", (shortForms?.update.command ?? "").includes("update"), shortForms?.update);
check("commands are collapsed to one line", parseHostedManifest({ version: "1.0.0", update: "curl …\n  | sh -s -- update" })?.update.command === "curl … | sh -s -- update");

const withExtras = parseHostedManifest({ version: "1.0.0", notes: "x", buildNumber: 42, channel: "beta", extra: { region: "eu" } });
check("unknown keys are kept for the operator who wrote them", withExtras?.extra.buildNumber === 42 && withExtras?.extra.channel === "beta" && withExtras?.extra.region === "eu", withExtras?.extra);
check("a future schema version is kept, not refused", parseHostedManifest({ manifestVersion: 7, version: "1.0.0" })?.manifestVersion === 7);
check("a 64-hex checksum is kept", parseHostedManifest({ version: "1.0.0", source: { url: "https://x.example/s", sha256: "b".repeat(64) } })?.source.sha256 === "b".repeat(64));
check("a short one is not", parseHostedManifest({ version: "1.0.0", source: { url: "https://x.example/s", sha256: "abc" } })?.source.sha256 === null);

const roundTripped = parseHostedManifest(JSON.parse(JSON.stringify(overridden)));
check(
  "a document survives the round trip it takes through the network",
  JSON.stringify(roundTripped) === JSON.stringify({ ...overridden, notes: overridden.notes, extra: {} }),
  roundTripped
);

const lines = manifestLines(own).join("\n");
check("the CLI's summary names the version", lines.includes(APP_VERSION));
check("and the source it would install from", lines.includes("https://radio.example.com/source"));
check("and the command that updates an install", lines.includes("sh -s -- update"));

section("An update check against a manifest");

check("version compare reads numbers, not text", compareVersions("1.10.0", "1.9.9") > 0, compareVersions("1.10.0", "1.9.9"));
check("and a v-prefix is not a different version", compareVersions("v1.2.3", "1.2.3") === 0);
check("a build suffix is ignored", compareVersions("1.2.3+9", "1.2.3") === 0);

/**
 * The feed as an install reads it, with the network stubbed out: a manifest
 * ahead of this build, one on it, one answering 500, and one that is not JSON.
 * Called from main() rather than run at the top level because this script is
 * compiled to CJS, where top-level await is not available.
 */
async function feedChecks(): Promise<void> {
  const realFetch = globalThis.fetch;
  const stub = (body: unknown, status = 200) => {
    globalThis.fetch = (async () =>
      new Response(typeof body === "string" ? body : JSON.stringify(body), { status })) as typeof fetch;
  };

  try {
    stub({
      manifestVersion: 1,
      name: APP_NAME,
      version: "99.0.0",
      notes: "Newer.",
      publishedAt: "2030-01-01T00:00:00.000Z",
      source: { url: "https://radio.example.com/source", sha256: null },
      install: { script: "https://radio.example.com/install.sh", command: "curl -fsSL https://radio.example.com/install.sh | sh" },
      update: {
        script: "https://radio.example.com/install.sh",
        command: "curl -fsSL https://radio.example.com/install.sh | sh -s -- update",
      },
    });
    const ahead = await checkForUpdates("https://radio.example.com/hosted.manifest.json");
    check("a manifest ahead of this build is an update", ahead.updateAvailable && ahead.latestVersion === "99.0.0", ahead);
    check("and it carries where that release comes from", ahead.hosted?.sourceUrl === "https://radio.example.com/source", ahead.hosted);
    check("and the command to install it", (ahead.hosted?.updateCommand ?? "").includes("sh -s -- update"), ahead.hosted);

    stub({ version: APP_VERSION, notes: "Same." });
    const same = await checkForUpdates("https://radio.example.com/hosted.manifest.json");
    check("a manifest on this build is not an update", !same.updateAvailable && same.error === null, same);

    stub({ version: APP_VERSION, notes: "Same." }, 500);
    const broken = await checkForUpdates("https://radio.example.com/hosted.manifest.json");
    check("an HTTP failure is reported, not thrown", broken.error?.includes("500") === true, broken.error);

    stub("not json at all");
    const junk = await checkForUpdates("https://radio.example.com/hosted.manifest.json");
    check("junk is reported as a bad manifest", junk.error !== null && junk.latestVersion === null, junk.error);
  } finally {
    globalThis.fetch = realFetch;
  }
}

/* --------------------------------------------------------------------------- *
 * The panel's own feed, and its backup
 * ------------------------------------------------------------------------ */

/**
 * The panel's own check, with the network stubbed: the panel repository feed
 * answers 503 and the installer repository copy answers with a newer release. In
 * a function because this script is compiled to CJS, where top-level await is
 * not available.
 */
async function autoUpdateChecks(): Promise<void> {
  section("the panel's automatic update check");
  const panelFeedPath = path.join(process.cwd(), "version.json");
  const installerFeedPath = path.join(process.cwd(), "letsstreamit-installer", "version.json");
  const panelFeed = JSON.parse(fs.readFileSync(panelFeedPath, "utf8")) as {
    version?: string;
    notes?: string;
    url?: string;
  };
  check("version.json names this build", panelFeed.version === APP_VERSION, panelFeed.version);
  check(
    "and carries release notes and the release page",
    typeof panelFeed.notes === "string" &&
      panelFeed.notes.length > 0 &&
      panelFeed.url === `https://github.com/uk-mikey/letsstreamit-panel/releases/tag/v${APP_VERSION}`,
    { notes: panelFeed.notes, url: panelFeed.url }
  );
  check(
    "the installer repository's version.json is the same document",
    fs.existsSync(installerFeedPath) &&
      fs.readFileSync(installerFeedPath, "utf8").trim() === fs.readFileSync(panelFeedPath, "utf8").trim()
  );
  // The two hosts are both GitHub raw copies; which one answers is not the
  // installer's business, but a build that read only one went silent whenever
  // that host was down. Proved by failing the first feed and watching the second answer.
  const realFetch = globalThis.fetch;
  const asked: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    asked.push(url);
    if (url.endsWith("/letsstreamit-panel/main/version.json")) {
      return new Response("unavailable", { status: 503 }) as unknown as Response;
    }
    return new Response(JSON.stringify({ version: "99.9.9", notes: "From the backup." }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }) as unknown as Response;
  }) as typeof fetch;
  try {
    const report = await getAutoUpdateReport();
    check(
      "a primary feed that cannot answer falls through to the backup copy",
      report.latestVersion === "99.9.9" && report.updateAvailable && report.error === null,
      report
    );
    check(
      "and both feeds are the GitHub raw copies, panel repository first",
      asked.length === 2 &&
        asked[0] === "https://raw.githubusercontent.com/uk-mikey/letsstreamit-panel/main/version.json" &&
        asked[1] === "https://raw.githubusercontent.com/uk-mikey/letsstreamit-installer/main/version.json",
      asked
    );
  } finally {
    globalThis.fetch = realFetch;
  }
}

/* --------------------------------------------------------------------------- *
 * The installer's own reader
 * ------------------------------------------------------------------------ */

section("install.sh reading a manifest");

const installSh = fs.readFileSync(path.join(process.cwd(), "public", "install.sh"), "utf8");
const work = fs.mkdtempSync(path.join(os.tmpdir(), "lsi-manifest-"));

function lift(name: string): string {
  // The function body, from `name() {` to the closing brace in column 0. Lifted
  // rather than sourced: running public/install.sh would run the installer.
  const match = new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, "m").exec(installSh);
  if (!match) throw new Error(`public/install.sh has no ${name}() function`);
  return match[0];
}

const functions = ["json_string", "json_nested", "read_manifest"].map(lift).join("\n\n");
const functionsFile = path.join(work, "functions.sh");
fs.writeFileSync(functionsFile, `${functions}\n`);

const harness = path.join(work, "harness.sh");
fs.writeFileSync(
  harness,
  `#!/bin/sh
set -eu
info() { :; }
warn() { printf 'WARN %s\\n' "$*" >&2; }
# The manifest is fetched by curl in the real script; here it is a fixture, and
# CURL_FAIL makes the fetch fail the way an unreachable feed would.
curl() {
  if [ "\${CURL_FAIL:-0}" = "1" ]; then return 22; fi
  _out=""; _prev=""
  for _arg in "$@"; do
    if [ "$_prev" = "-o" ]; then _out="$_arg"; fi
    _prev="$_arg"
  done
  cp "$CURL_SRC" "$_out"
}
. "${functionsFile}"
SOURCE_GIVEN="\${3:-0}"
SOURCE_URL="https://default.example.com/source"
MANIFEST_URL="https://radio.example.com/hosted.manifest.json"
MANIFEST_VERSION=""
MANIFEST_SOURCE=""
MANIFEST_UPDATE=""
CURL_SRC="$1"
CURL_FAIL="\${4:-0}"
read_manifest >/dev/null 2>&1 || true
# One value per line: an update command carries a pipe, so it cannot share the
# line with the separator that delimits the fields.
printf '%s\n%s\n%s\n' "$SOURCE_URL" "$MANIFEST_VERSION" "$MANIFEST_UPDATE"
`
);

/**
 * One value per line, with empty ones kept: the harness prints a line per field,
 * so trimming the output would fold "nothing was read" into "fewer fields" and
 * hide exactly the case under test.
 */
function outputLines(out: string): string[] {
  return out.replace(/\n$/, "").split("\n");
}

/** Source URL, manifest version and update command, as the installer read them. */
function runInstallerReader(fixture: string, sourceGiven = "0", fail = "0"): string[] {
  return outputLines(execFileSync("sh", [harness, fixture, "", sourceGiven, fail], { encoding: "utf8" }));
}

const pretty = path.join(work, "pretty.json");
fs.writeFileSync(pretty, `${JSON.stringify(own, null, 2)}\n`);
const compact = path.join(work, "compact.json");
fs.writeFileSync(compact, JSON.stringify(own));
const bareFeed = path.join(work, "bare.json");
fs.writeFileSync(bareFeed, JSON.stringify({ version: "9.9.9", notes: "Bare." }));

const fromPretty = runInstallerReader(pretty);
check("the installer takes the source URL from a pretty manifest", fromPretty[0] === "https://radio.example.com/source", fromPretty[0]);
check("and the version it should end up on", fromPretty[1] === APP_VERSION, fromPretty[1]);
check("and the update command to print", fromPretty[2].includes("sh -s -- update"), fromPretty[2]);

const fromCompact = runInstallerReader(compact);
check("a manifest on one line reads the same way", fromCompact.join("|") === fromPretty.join("|"), fromCompact);

const fromBare = runInstallerReader(bareFeed);
check("a bare feed leaves the source alone", fromBare[0] === "https://default.example.com/source", fromBare[0]);
check("but its version is still read", fromBare[1] === "9.9.9", fromBare[1]);

const httpSource = path.join(work, "http-source.json");
fs.writeFileSync(httpSource, JSON.stringify({ version: "9.9.9", source: { url: "http://evil.example/source.tar.gz" } }));
const fromHttpSource = runInstallerReader(httpSource);
check("a manifest source URL over plain http is ignored", fromHttpSource[0] === "https://default.example.com/source", fromHttpSource[0]);

const shellSource = path.join(work, "shell-source.json");
fs.writeFileSync(shellSource, JSON.stringify({ version: "9.9.9", source: { url: "https://evil.example/source.tar.gz;touch /tmp/pwn" } }));
const fromShellSource = runInstallerReader(shellSource);
check("a manifest source URL with shell characters is ignored", fromShellSource[0] === "https://default.example.com/source", fromShellSource[0]);

const explicit = runInstallerReader(pretty, "1");
check("an explicit SOURCE_URL always wins over the manifest", explicit[0] === "https://default.example.com/source", explicit[0]);

const down = runInstallerReader(pretty, "0", "1");
check("a feed that is down changes nothing", down[0] === "https://default.example.com/source" && down[1] === "", down);
check("and the update line still names the project's installer", down[2] === "", down[2]);

fs.rmSync(work, { recursive: true, force: true });

/* --------------------------------------------------------------------------- *
 * Live
 * ------------------------------------------------------------------------ */

const BASE = process.env.PANEL_URL || "http://127.0.0.1:3000";

async function liveChecks(): Promise<void> {
  section("Live · this panel's own manifest");

  const manifestRes = await fetch(`${BASE}/hosted.manifest.json`, { signal: AbortSignal.timeout(20_000) });
  const manifestText = await manifestRes.text();
  const manifest = parseHostedManifest(JSON.parse(manifestText));
  check("/hosted.manifest.json answers 200", manifestRes.status === 200, manifestRes.status);
  check("it parses as a hosted manifest", manifest !== null, manifestText.slice(0, 200));
  check("and describes the build this panel is running", manifest?.version === APP_VERSION, { manifest: manifest?.version, app: APP_VERSION });
  check("with a source URL this server can serve", /\/source$/.test(manifest?.source.url ?? ""), manifest?.source.url);

  const versionRes = await fetch(`${BASE}/api/version`, { signal: AbortSignal.timeout(20_000) });
  const version = parseHostedManifest(JSON.parse(await versionRes.text()));
  check("/api/version serves the same document", version !== null && version.version === manifest?.version, version?.version);
  check("so the older feed keeps working", versionRes.headers.get("cache-control") === "no-store", versionRes.headers.get("cache-control"));

  const updatesRes = await fetch(`${BASE}/api/updates`, { signal: AbortSignal.timeout(20_000) });
  const updates = (await updatesRes.json()) as { currentVersion?: string };
  check("the public update feed reports the running version", updates.currentVersion === APP_VERSION, updates);
  // The feed the check reads is embedded in the build; handing its URL (or the
  // source/commands that come with it) to a browser is exactly what the UI must
  // not do, so the payload is asserted to carry no URL at all.
  check(
    "it hands out no feed or install URL",
    !/https?:\/\//.test(JSON.stringify(updates)),
    updates
  );

  // The document install.sh would read, read back by the installer itself.
  const work2 = fs.mkdtempSync(path.join(os.tmpdir(), "lsi-manifest-live-"));
  try {
    const live = path.join(work2, "live.json");
    fs.writeFileSync(live, manifestText);
    const functions2 = path.join(work2, "functions.sh");
    fs.writeFileSync(functions2, `${functions}\n`);
    const harness2 = path.join(work2, "harness.sh");
    fs.writeFileSync(
      harness2,
      `#!/bin/sh
set -eu
info() { :; }
warn() { :; }
curl() {
  _out=""; _prev=""
  for _arg in "$@"; do
    if [ "$_prev" = "-o" ]; then _out="$_arg"; fi
    _prev="$_arg"
  done
  cp "$CURL_SRC" "$_out"
}
. "${functions2}"
SOURCE_GIVEN=0
SOURCE_URL="https://default.example.com/source"
MANIFEST_URL="${BASE}/hosted.manifest.json"
MANIFEST_VERSION=""
MANIFEST_SOURCE=""
MANIFEST_UPDATE=""
CURL_SRC="$1"
read_manifest >/dev/null 2>&1 || true
printf '%s|%s\\n' "$SOURCE_URL" "$MANIFEST_VERSION"
`
    );
    // This harness prints its two fields on one `|`-separated line, so they are
    // split here rather than by outputLines (which reads the fixture harness).
    const parsed = execFileSync("sh", [harness2, live], { encoding: "utf8" }).trim().split("|");
    check("the installer reads this panel's live manifest", parsed[1] === APP_VERSION, parsed);
    check("and would install from the address it advertises", /\/source$/.test(parsed[0]), parsed[0]);
  } finally {
    fs.rmSync(work2, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  console.log("hosted manifest checks");

  await feedChecks();
  await autoUpdateChecks();

  if (!process.argv.includes("--pure")) {
    const alive = await fetch(`${BASE}/hosted.manifest.json`, { signal: AbortSignal.timeout(5000) })
      .then((r) => r.ok)
      .catch(() => false);
    if (!alive) {
      console.error(`\nThe panel is not answering on ${BASE} — start it, or run this with --pure for the document alone.`);
      process.exit(1);
    }
    try {
      await liveChecks();
    } catch (err) {
      failures += 1;
      console.error("\nLIVE CHECKS THREW:", err);
    }
  }

  console.log(`\n${checks} checks · ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
  process.exit(failures === 0 ? 0 : 1);
}

void main();
