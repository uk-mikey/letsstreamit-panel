#!/usr/bin/env node
/**
 * Runs the source-archive generator before `next build`.
 *
 * `tsx` is a devDependency, and a production install (`npm ci --omit=dev`, which
 * is what a hosting build does) leaves it out of node_modules entirely. The generator
 * is a TypeScript module that imports the `/source` route, so it cannot run under
 * plain node — the prebuild step then dies with `tsx: not found` and the whole
 * build stops before producing anything, even when `public/source.tar.gz` is
 * already sitting there from an earlier build.
 *
 * So: regenerate when tsx is available, otherwise keep the archive already on
 * disk, and only fail when there is nothing to ship. That last case has to fail,
 * because next.config.ts rewrites `/source` to this file and a Workers build has
 * no filesystem to fall back to.
 *
 * Which archive `/source` serves depends on the build:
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
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";

const root = process.cwd();
const archive = path.join(root, "public", "source.tar.gz");
const tsx = path.join(root, "node_modules", ".bin", "tsx");

/** Config a Freebuff Sites build is prepared with; a plain check-out has neither. */
const hosted =
  existsSync(path.join(root, "freebuff.wrangler.jsonc")) ||
  existsSync(path.join(root, "freebuff-sites-build"));

const requested = process.env.INSTALL_PINNED_SOURCE?.trim();
const pinned = requested === "1" || (requested !== "0" && hosted);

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

console.error(
  "prebuild: tsx is not installed and public/source.tar.gz is missing, so /source would 404.\n" +
    "Install the devDependencies (npm install --include=dev) and build again."
);
process.exit(1);
