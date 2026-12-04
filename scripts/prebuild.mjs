#!/usr/bin/env node
/**
 * Runs the source-archive generator before `next build`.
 *
 * `tsx` is a devDependency, and a production install (`npm ci --omit=dev`, which is
 * what a hosting build does) leaves it out of node_modules entirely. The generator
 * is a TypeScript module that imports the `/source` route, so it cannot run under
 * plain node — the prebuild step then dies with `tsx: not found` and the whole
 * build stops before producing anything, even when `public/source.tar.gz` is
 * already sitting there from an earlier build.
 *
 * So: regenerate when tsx is available, otherwise keep the archive already on
 * disk, and only fail when there is nothing to ship. That last case has to fail,
 * because next.config.ts rewrites `/source` to this file and a Workers build has
 * no filesystem to fall back to.
 */
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";

const root = process.cwd();
const archive = path.join(root, "public", "source.tar.gz");
const tsx = path.join(root, "node_modules", ".bin", "tsx");

if (existsSync(tsx)) {
  const result = spawnSync(tsx, ["scripts/build-source-archive.ts"], {
    cwd: root,
    stdio: "inherit",
    // A build ships whatever the installer pins, so `/source` stays a mirror an
    // install can actually use; scripts/build-source-archive.ts explains why a
    // tree archive cannot satisfy that pin.
    env: { ...process.env, INSTALL_PINNED_SOURCE: "1" },
  });
  process.exit(result.status ?? 1);
}

if (existsSync(archive)) {
  console.warn(
    "prebuild: tsx is not installed (production install) — keeping the existing public/source.tar.gz"
  );
  process.exit(0);
}

console.error(
  "prebuild: tsx is not installed and public/source.tar.gz is missing, so /source would 404.\n" +
    "Install the devDependencies (npm install --include=dev) and build again."
);
process.exit(1);
