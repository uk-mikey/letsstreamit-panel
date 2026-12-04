/**
 * Writes the source tarball the installer downloads as a static asset.
 *
 * On a self-hosted panel `/source` is built on demand from the files on disk.
 * Cloudflare Workers have no filesystem, so the same archive has to exist
 * before the Worker is bundled: this script calls the route's own `GET` (one
 * allow-list, one tar writer), then writes the bytes to `public/source.tar.gz`.
 * `next.config.ts` rewrites `/source` to that file when it is present.
 *
 * Two modes:
 *
 *  - Pinned (`INSTALL_PINNED_SOURCE=1`, which `prebuild` sets for this project's
 *    own hosted build only): the deployed `/source` has to be the archive
 *    `install.sh` pins in `SOURCE_SHA256`, or a fallback download from it is
 *    refused as "not the <release> source this installer ships" and the mirror
 *    list walks straight past it. A tree archive can never satisfy that — any
 *    commit since the release changes its bytes — so the release asset named by
 *    `DEFAULT_SOURCE_URL` is fetched, checked against the pin and shipped as-is.
 *  - Tree (the default, what `verify:release` drives, and what every build of
 *    someone else's check-out gets): archive the files on disk. A self-hosted
 *    panel installs itself; shipping upstream's release archive there would
 *    silently drop that install's local changes.
 *
 * A pinned build with no network to the release page logs a warning and falls
 * back to the tree archive; the pin then only covers the GitHub and Drive copies.
 *
 * Runs from `prebuild` and `predev`; the file is gitignored.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { GET } from "../src/app/source/route";

/** `SOURCE_SHA256="${SOURCE_SHA256:-<digest>}"` — the operator-overridable default. */
const DEFAULT_PIN = /^SOURCE_SHA256="\$\{SOURCE_SHA256:-([0-9a-f]{64})\}"/m;
const PLAIN_PIN = /^SOURCE_SHA256="([0-9a-f]{64})"/m;
const RELEASE_URL = /^DEFAULT_SOURCE_URL="([^"]+)"/m;

// A publish build must not stall on this: a builder that cannot reach the release
// page falls back to the tree archive in under a minute instead of hanging.
const FETCH_TIMEOUT_MS = 60_000;

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** The release `public/install.sh` promises to install, or null when it pins none. */
function pinnedRelease(): { pin: string; url: string } | null {
  const script = path.join(process.cwd(), "public", "install.sh");
  if (!fs.existsSync(script)) return null;
  const text = fs.readFileSync(script, "utf8");
  const pin = DEFAULT_PIN.exec(text)?.[1] ?? PLAIN_PIN.exec(text)?.[1] ?? "";
  const url = RELEASE_URL.exec(text)?.[1] ?? "";
  if (!pin || !url) return null;
  return { pin, url };
}

async function treeArchive(): Promise<Buffer> {
  // The route only reads the URL on a host without a project tree; here the
  // tree exists, so any absolute request URL is a valid placeholder.
  const res = await GET(new Request("http://localhost/source"));
  if (!res.ok) {
    throw new Error(`source route returned ${res.status}: ${await res.text()}`);
  }
  return Buffer.from(await res.arrayBuffer());
}

async function write(archive: Buffer, note: string): Promise<void> {
  const out = path.join(process.cwd(), "public", "source.tar.gz");
  await mkdir(path.dirname(out), { recursive: true });
  await writeFile(out, archive);
  console.log(`source archive: public/source.tar.gz (${archive.length} bytes) — ${note}`);
}

async function main(): Promise<void> {
  const out = path.join(process.cwd(), "public", "source.tar.gz");
  const release = process.env.INSTALL_PINNED_SOURCE === "1" ? pinnedRelease() : null;

  if (release) {
    if (fs.existsSync(out) && sha256(fs.readFileSync(out)) === release.pin) {
      await write(fs.readFileSync(out), "the pinned release, already on disk");
      return;
    }
    try {
      const res = await fetch(release.url, {
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        headers: { "user-agent": "letsstreamit-prebuild" },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} from ${release.url}`);
      const archive = Buffer.from(await res.arrayBuffer());
      const digest = sha256(archive);
      if (digest !== release.pin) {
        throw new Error(`downloaded ${digest.slice(0, 12)}…, but SOURCE_SHA256 pins ${release.pin.slice(0, 12)}…`);
      }
      await write(archive, `the pinned ${digest.slice(0, 8)}… release`);
      return;
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      console.warn(
        `prebuild: cannot ship the pinned release archive (${reason}).\n` +
          "prebuild: /source will serve this tree's archive instead, which fails the installer's\n" +
          "prebuild: SOURCE_SHA256 pin, so installs will skip it and use another mirror."
      );
    }
  }

  await write(await treeArchive(), release ? "this tree (pin not satisfiable here)" : "this tree");
}

main().catch((err: unknown) => {
  console.error(`source archive failed: ${(err as Error).message}`);
  process.exit(1);
});
