#!/usr/bin/env node
/**
 * Runs the source-archive generator before `next build`.
 *
 * `/source` is served from `public/source.tar.gz`: next.config rewrites it there,
 * and a Workers bundle has no filesystem to build one from. That file is
 * gitignored, so every publish has to produce it during the build — and a
 * production install (`npm ci --omit=dev`, which is what a hosting build does)
 * leaves out `tsx`, the only way to run the TypeScript generator. A build that
 * needs either one fails before it ever reaches a deploy.
 *
 * So, in order:
 *
 *  1. `tsx` present — run the generator (it writes the right archive for this
 *     build; scripts/build-source-archive.ts decides between the pinned release
 *     and this tree).
 *  2. `tsx` absent, archive already on disk — keep it.
 *  3. `tsx` absent, archive missing, hosted build — fetch the pinned release
 *     asset with plain node (no tsx needed), check it against SOURCE_SHA256 and
 *     write it. This is the clean-checkout publish path.
 *  4. Nothing above worked — fail loudly: a Worker without the archive answers
 *     404 at /source, and an installer that cannot download is worse than a
 *     build that stops.
 *
 * Which archive `/source` serves:
 *
 *  - Hosted build (this project's own deployment, recognised by the Freebuff
 *    Sites config it is built with): the pinned release. install.sh downloads
 *    `/source` as its first archive mirror and refuses anything that is not the
 *    `SOURCE_SHA256` release, so a snapshot of the deployed tree would be
 *    silently skipped and the mirror would look dead.
 *  - Anyone else's build: their own tree. A fork or a self-hosted check-out
 *    must be able to install *itself* — serving upstream's release archive there
 *    would quietly drop every local change.
 *
 * INSTALL_PINNED_SOURCE wins over the detection either way: `1` ships the
 * release archive, `0` ships the tree.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";

const root = process.cwd();
const archive = path.join(root, "public", "source.tar.gz");
const tsx = path.join(root, "node_modules", ".bin", "tsx");
const FETCH_TIMEOUT_MS = 60_000;

/** Config a Freebuff Sites build is prepared with; a plain check-out has neither. */
const hosted =
  existsSync(path.join(root, "freebuff.wrangler.jsonc")) || existsSync(path.join(root, "freebuff-sites-build"));

const requested = process.env.INSTALL_PINNED_SOURCE?.trim();
const pinned = requested === "1" || (requested !== "0" && hosted);

/** `SOURCE_SHA256="${SOURCE_SHA256:-<digest>}"` and the release asset URL. */
function pinnedRelease() {
  const script = path.join(root, "public", "install.sh");
  if (!existsSync(script)) return null;
  const text = readFileSync(script, "utf8");
  const pin =
    /^SOURCE_SHA256="\$\{SOURCE_SHA256:-([0-9a-f]{64})\}"/m.exec(text)?.[1] ??
    /^SOURCE_SHA256="([0-9a-f]{64})"/m.exec(text)?.[1] ??
    "";
  const url = /^DEFAULT_SOURCE_URL="([^"]+)"/m.exec(text)?.[1] ?? "";
  if (!pin || !url) return null;
  return { pin, url };
}

/** Step 3: the clean-checkout publish path, with no tsx and nothing on disk. */
async function shipPinnedReleaseWithoutTsx() {
  const release = pinnedRelease();
  if (!release) return false;
  try {
    const res = await fetch(release.url, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { "user-agent": "letsstreamit-prebuild" },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${release.url}`);
    const bytes = Buffer.from(await res.arrayBuffer());
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (digest !== release.pin) {
      throw new Error(`downloaded ${digest.slice(0, 12)}…, but SOURCE_SHA256 pins ${release.pin.slice(0, 12)}…`);
    }
    mkdirSync(path.dirname(archive), { recursive: true });
    writeFileSync(archive, bytes);
    console.log(
      `prebuild: tsx is not installed — fetched the pinned release archive to public/source.tar.gz ` +
        `(${bytes.length} bytes, ${digest.slice(0, 8)}…)`
    );
    return true;
  } catch (err) {
    console.warn(`prebuild: could not fetch the pinned release archive: ${err instanceof Error ? err.message : err}`);
    return false;
  }
}

if (existsSync(tsx)) {
  const result = spawnSync(tsx, ["scripts/build-source-archive.ts"], {
    cwd: root,
    stdio: "inherit",
    // This project's deployment ships whatever the installer pins, so `/source`
    // stays a mirror an install can actually use; scripts/build-source-archive.ts
    // explains why a tree archive cannot satisfy that pin.
    env: { ...process.env, INSTALL_PINNED_SOURCE: pinned ? "1" : "0" },
  });
  process.exit(result.status ?? 1);
}

if (existsSync(archive)) {
  console.warn(
    `prebuild: tsx is not installed (production install) — keeping the existing public/source.tar.gz ` +
      `(${pinned ? "the pinned release" : "this tree's archive"})`
  );
  process.exit(0);
}

if (pinned && (await shipPinnedReleaseWithoutTsx())) {
  process.exit(0);
}

console.error(
  "prebuild: no public/source.tar.gz could be produced, so /source would 404.\n" +
    "Install the devDependencies (npm install --include=dev) and build again, or set\n" +
    "INSTALL_PINNED_SOURCE=1 on a build with network access to the release asset."
);
process.exit(1);
