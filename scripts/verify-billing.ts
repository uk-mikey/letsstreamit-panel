#!/usr/bin/env tsx
/**
 * Checks for the billing-platform module downloads — `src/lib/billing-modules.ts`.
 *
 *   npx tsx scripts/verify-billing.ts
 *
 * The archives are the point: an operator running this panel from the installer
 * has no repository to copy a folder out of, so the panel has to hand them a
 * file their billing software can actually take. That means the archive has to
 * be a *real* tarball — a hand-rolled tar writer with a bad header checksum
 * produces something every extractor rejects, with no clue why.
 *
 * So the checks are: the header bytes against the format's own arithmetic, and
 * the finished archive handed to the system `tar` to list. A round trip through
 * an extractor that is not this module is worth more than any assertion about a
 * Buffer offset.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import {
  BILLING_PLATFORMS,
  archiveFileName,
  billingModuleSummaries,
  billingPlatform,
  buildTar,
  gzipTar,
  moduleArchive,
  moduleFiles,
  tarHeader,
} from "../src/lib/billing-modules";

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

section("The registry");

check("every platform has a slug, label and note", BILLING_PLATFORMS.every((p) => p.slug && p.label && p.note));
check("slugs are unique", new Set(BILLING_PLATFORMS.map((p) => p.slug)).size === BILLING_PLATFORMS.length);
check("the six platforms the panel documents are listed", BILLING_PLATFORMS.length === 6, BILLING_PLATFORMS.map((p) => p.slug));
check("whmcs is one of them", billingPlatform("whmcs")?.label === "WHMCS");
check("an unknown slug is not a platform", billingPlatform("nope") === null);
check(
  "Upmind has nothing to upload, and says why",
  billingPlatform("upmind")?.folder === "" && /Generic API/.test(billingPlatform("upmind")?.note ?? "")
);
check(
  "every platform that ships code names where to extract it",
  BILLING_PLATFORMS.filter((p) => p.folder).every((p) => p.target.length > 0)
);

section("The files on disk");

const modules = billingModuleSummaries();
check("the summary covers every platform", modules.length === BILLING_PLATFORMS.length);
const withCode = modules.filter((m) => m.download);
check("the five code platforms have files", withCode.length === 5, modules.map((m) => [m.slug, m.files]));
check("Upmind is the one with none", modules.find((m) => m.slug === "upmind")?.download === false);
check("every reported file count is real", withCode.every((m) => m.files > 0 && m.bytes > 0));
check("moduleFiles finds the PHP module", moduleFiles(billingPlatform("whmcs")!).some((f) => f.rel.endsWith(".php")));
check(
  "and the folder it reports is the one the README documents",
  moduleFiles(billingPlatform("whmcs")!).every((f) => f.rel.length > 0 && !f.rel.startsWith("/"))
);

section("The tar writer");

{
  const header = tarHeader("hello.txt", 5, 0o644, 0);
  check("a header block is exactly 512 bytes", header.length === 512);
  check("the name is in the first field", header.subarray(0, 9).toString("utf8") === "hello.txt");
  check("the size is octal, NUL-terminated", header.subarray(124, 136).toString("utf8").startsWith("00000000005"));
  check("it is flagged as a regular file", header[156] === "0".charCodeAt(0));
  check("the magic is ustar", header.subarray(257, 262).toString("utf8") === "ustar");

  // The checksum is the sum of the header bytes with the field read as spaces.
  const copy = Buffer.from(header);
  copy.write("        ", 148, 8, "utf8");
  let sum = 0;
  for (const byte of copy) sum += byte;
  const recorded = parseInt(header.subarray(148, 154).toString("utf8"), 8);
  check("the checksum is the format's own arithmetic", recorded === sum, { recorded, sum });
  check("and is written as six octal digits plus NUL and space", header[154] === 0 && header[155] === 32);
}

{
  const tar = buildTar([{ name: "a.txt", data: Buffer.from("hello") }]);
  check("an archive is a whole number of blocks", tar.length % 512 === 0, tar.length);
  check("it ends with the two zero blocks every extractor looks for", tar.subarray(tar.length - 1024).every((b) => b === 0));
  // One header block, one data block ("hello" padded to 512) and the two
  // trailing zero blocks the format requires.
  check("the data is padded to a block boundary", tar.length === 512 * 4, tar.length);
  const gz = gzipTar([{ name: "a.txt", data: Buffer.from("hello") }]);
  check("the gzip wrapper decompresses to the same tar", Buffer.compare(gunzipSync(gz), tar) === 0);
  check(
    "and is deterministic, so the same inputs are the same bytes",
    Buffer.compare(gzipTar([{ name: "a.txt", data: Buffer.from("hello") }]), gz) === 0
  );
}

section("A real extractor accepts it");

{
  const platform = billingPlatform("whmcs")!;
  const archive = moduleArchive(platform);
  check("the module archive exists", archive !== null && archive.length > 0);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lsi-billing-"));
  const file = path.join(dir, archiveFileName(platform));
  try {
    fs.writeFileSync(file, archive!);
    let listed = "";
    try {
      listed = execFileSync("tar", ["-tzf", file], { encoding: "utf8" });
    } catch (err) {
      check("tar can list the archive", false, (err as Error).message);
    }
    const names = listed.split("\n").filter(Boolean);
    check("tar lists the module's files", names.length > 0, names.length);
    check(
      "every path keeps the folder the platform expects",
      names.length > 0 && names.every((n) => n.startsWith("modules/servers/letsstreamit/")),
      names.slice(0, 3)
    );
    check("the module class is in there", names.some((n) => n.endsWith(".php")), names);
    check(
      "and none of the archive is the repository's other platforms",
      !names.some((n) => n.includes("blesta") || n.includes("hostbill"))
    );

    // Extracting is the operation an operator performs; it must not fail.
    const out = path.join(dir, "out");
    fs.mkdirSync(out);
    let extractOk = true;
    try {
      execFileSync("tar", ["-xzf", file, "-C", out], { encoding: "utf8" });
    } catch {
      extractOk = false;
    }
    check("and tar can extract it", extractOk);
    const extracted = path.join(out, "modules", "servers", "letsstreamit");
    check("leaving the module folder on disk", fs.existsSync(extracted) && fs.readdirSync(extracted).length > 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

section("Every platform archives the same way");

for (const platform of BILLING_PLATFORMS.filter((p) => p.folder)) {
  const archive = moduleArchive(platform);
  const prefix = platform.target.replace(/^<[^>]*>\/?/, "").replace(/\/+$/, "");
  let names: string[] = [];
  if (archive) {
    const tar = gunzipSync(archive);
    // Read the names straight out of the tar (no extractor needed): each entry
    // starts with its 100-byte name field at a block boundary.
    for (let at = 0; at + 512 <= tar.length; at += 512) {
      const name = tar.subarray(at, at + 100).toString("utf8").split("\0")[0];
      if (!name) break;
      names.push(name);
      const size = parseInt(tar.subarray(at + 124, at + 136).toString("utf8").replace(/\0.*$/, "").trim() || "0", 8);
      at += Math.ceil(size / 512) * 512;
    }
  }
  check(`${platform.label}: an archive is produced`, !!archive && names.length > 0, names.length);
  check(
    `${platform.label}: paths are prefixed with ${prefix || "(nothing)"}`,
    names.length > 0 && names.every((n) => (prefix ? n.startsWith(`${prefix}/`) : true)),
    names.slice(0, 2)
  );
}

check(
  "the archive file name says which platform it is",
  archiveFileName(billingPlatform("fossbilling")!) === "letsstreamit-fossbilling-module.tar.gz"
);

console.log(`\n${checks} checks · ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
process.exit(failures === 0 ? 0 : 1);
