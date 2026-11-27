/**
 * Write this release's hosted manifest to a file.
 *
 *   npm run manifest -- --origin https://radio.example.com
 *   npm run manifest -- --origin https://radio.example.com --out dist/hosted.manifest.json
 *
 * A panel already serves its own manifest at /hosted.manifest.json and
 * /api/version (see src/lib/hosted-manifest.ts), built from the origin each
 * request arrives on — so a self-hoster needs this script only to publish the
 * document somewhere the panel is *not*: a static host, an object store, a CDN,
 * or a bundle handed to another machine. It is also how a specific release is
 * pinned, because the version, source URL and date are written down once instead
 * of being read from whatever the server happens to be running.
 *
 * Reads nothing but package.json (for the version and the Node floor), so it runs
 * before an install as happily as after one.
 */
import fs from "node:fs";
import path from "node:path";
import { APP_NAME, buildHostedManifest, manifestLines, parseHostedManifest } from "../src/lib/hosted-manifest";

const args = process.argv.slice(2);

function flag(name: string): string | undefined {
  const at = args.findIndex((a) => a === `--${name}`);
  if (at >= 0) return args[at + 1] ?? "";
  const inline = args.find((a) => a.startsWith(`--${name}=`));
  return inline ? inline.slice(name.length + 3) : undefined;
}

function has(name: string): boolean {
  return args.includes(`--${name}`);
}

function help(): void {
  console.log(`Write a hosted manifest for this release.

Usage: npm run manifest -- [options]

  --origin <url>      Public origin this release is served from (required unless
                      APP_URL is set). Used for the source tarball, the installer
                      and both commands.
  --out <file>        Where to write it (default: ./hosted.manifest.json).
  --print-only        Print it without writing a file.
  --version <v>       Override the version (default: package.json).
  --notes <text>      Release notes for the admin update screen.
  --source <url>      Source tarball (default: <origin>/source).
  --sha256 <sum>      sha256 of that tarball, for installs that pin one.
  --release <url>     Human-facing release page.
  --published <date>  ISO date of the release (default: now).
  --port <n>          Panel port recorded in the manifest (default: 3000).
  --data-dir <path>   Data directory recorded in it (default: /var/lib/letsstreamit).
  --quiet             Write the file and say nothing else.
`);
}

if (has("help") || args.includes("-h")) {
  help();
  process.exit(0);
}

const origin = (flag("origin") || process.env.APP_URL || "").trim();
if (!origin) {
  console.error(
    "No origin: pass --origin https://radio.example.com (or set APP_URL). It is the address\n" +
      "installs will download this release from, so it has to be the one they can reach."
  );
  process.exit(1);
}

const sha256 = (flag("sha256") || "").trim().toLowerCase();
if (sha256 && !/^[0-9a-f]{64}$/.test(sha256)) {
  console.error(`--sha256 must be 64 hex characters (got ${sha256.length}). Dropped it — the field is optional.`);
}

const manifest = buildHostedManifest({
  origin,
  version: flag("version"),
  notes: flag("notes"),
  publishedAt: flag("published"),
  releaseUrl: flag("release") ?? null,
  sourceUrl: flag("source"),
  sourceSha256: /^[0-9a-f]{64}$/.test(sha256) ? sha256 : null,
  port: flag("port") ? Number(flag("port")) : undefined,
  dataDir: flag("data-dir"),
});

// Read it back through the parser before writing it: the file is consumed by
// another machine, and a document that does not survive this round trip would
// fail there rather than here.
const roundTripped = parseHostedManifest(manifest);
if (!roundTripped || roundTripped.version !== manifest.version) {
  console.error("Refusing to write a manifest that does not parse back to itself.");
  process.exit(1);
}

const body = `${JSON.stringify(roundTripped, null, 2)}\n`;

if (has("print-only")) {
  process.stdout.write(body);
} else {
  const out = path.resolve(flag("out") || "hosted.manifest.json");
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, body);
  if (!has("quiet")) {
    console.log(`${APP_NAME} ${manifest.version} — hosted manifest written to ${out}\n`);
    for (const line of manifestLines(roundTripped)) console.log(`  ${line}`);
    console.log(
      "\nServe that file as application/json, then point installs at it:\n" +
        `  MANIFEST_URL=${origin}/${path.basename(out)} sh install.sh update`
    );
  }
}
