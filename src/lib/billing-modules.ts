/**
 * The billing-platform modules shipped in `billing/`, and a way to hand one to an
 * operator as a file they can upload into WHMCS/Blesta/HostBill/ClientExec/
 * FOSSBIlling.
 *
 * The modules have always been in the repository, which is no help to somebody
 * running the panel from an installer: they need *a file* to drop into their
 * billing software's module directory. Two small pieces make that possible
 * without adding a dependency:
 *
 *   * {@link buildTar} / {@link gzipTar} — a minimal ustar writer (the format
 *     every platform's installer already understands, and what `tar xzf` reads);
 *   * {@link moduleArchive} — the folder for one platform, archived under a
 *     prefix that matches the path its README tells you to copy it to, so
 *     extracting lands the files where they belong.
 *
 * Upmind is listed but has no archive: its integration is a URL you paste, not
 * code you upload, and handing somebody an empty tarball would be a lie.
 */

import fs from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";

export type BillingPlatform = {
  slug: string;
  label: string;
  /** Repo-relative folder, or "" when there is nothing to upload. */
  folder: string;
  /** Where the archive should be extracted to inside the billing software. */
  target: string;
  /** One sentence: what this platform's module is, and anything version-sensitive. */
  note: string;
};

export const BILLING_PLATFORMS: BillingPlatform[] = [
  {
    slug: "whmcs",
    label: "WHMCS",
    folder: "billing/whmcs",
    target: "<whmcs>/modules/servers/letsstreamit",
    note: "PHP server module — copy the folder into modules/servers/, then add the server and its product.",
  },
  {
    slug: "blesta",
    label: "Blesta",
    folder: "billing/blesta",
    target: "<blesta>/components/modules/letsstreamit",
    note: "PHP module (5.x) — copy into components/modules/, then install it under Settings → Company → Modules.",
  },
  {
    slug: "hostbill",
    label: "HostBill",
    folder: "billing/hostbill",
    target: "<hostbill>/includes/modules/Hosting/letsstreamit",
    note: "PHP hosting module — the class name has to match the file name, which is HostBill's own rule.",
  },
  {
    slug: "clientexec",
    label: "ClientExec",
    folder: "billing/clientexec",
    target: "<clientexec>/plugins/server/letsstreamit",
    note: "PHP server plugin (6.x) — module APIs here are version-sensitive; the README says what was verified.",
  },
  {
    slug: "fossbilling",
    label: "FOSSBilling",
    folder: "billing/fossbilling",
    target: "<fossbilling>/library/Server/Manager/",
    note: "PHP server manager (0.7/0.8). Note the path: server managers live in library/Server/Manager/, not modules/Servers/.",
  },
  {
    slug: "upmind",
    label: "Upmind",
    folder: "",
    target: "",
    note: "Nothing to upload: Upmind has no customer-uploadable provider, so point its built-in Generic API at /api/provisioning/upmind.",
  },
];

export function billingPlatform(slug: string): BillingPlatform | null {
  return BILLING_PLATFORMS.find((p) => p.slug === slug) ?? null;
}

/* --------------------------------------------------------------------------- *
 * A minimal tar writer
 * ------------------------------------------------------------------------ */

const BLOCK = 512;

/** One octal field, NUL-terminated — the classic ustar encoding. */
function octal(value: number, length: number): Buffer {
  const text = Math.max(0, Math.floor(value)).toString(8).padStart(length - 1, "0").slice(0, length - 1);
  return Buffer.from(`${text}\0`, "utf8");
}

function text(value: string, length: number): Buffer {
  const buf = Buffer.alloc(length, 0);
  buf.write(value.slice(0, length - 1), 0, "utf8");
  return buf;
}

/**
 * A 512-byte ustar header. Pure, and checked in scripts/verify-billing.ts —
 * a wrong checksum here produces an archive that every extractor rejects, with
 * no clue as to why.
 */
export function tarHeader(name: string, size: number, mode = 0o644, mtime = 0): Buffer {
  const header = Buffer.alloc(BLOCK, 0);
  text(name, 100).copy(header, 0);
  octal(mode, 8).copy(header, 100);
  octal(0, 8).copy(header, 108); // uid
  octal(0, 8).copy(header, 116); // gid
  octal(size, 12).copy(header, 124);
  octal(mtime, 12).copy(header, 136);
  header.write("        ", 148, 8, "utf8"); // checksum spaces while summing
  header.write("0", 156, 1, "utf8"); // regular file
  text("ustar\0", 6).copy(header, 257);
  text("00", 2).copy(header, 263);
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8, "utf8");
  return header;
}

export type TarEntry = { name: string; data: Buffer; mode?: number; mtime?: number };

/** Concatenate entries into a `tar` stream (the two trailing zero blocks included). */
export function buildTar(entries: TarEntry[]): Buffer {
  const parts: Buffer[] = [];
  for (const entry of entries) {
    parts.push(tarHeader(entry.name, entry.data.length, entry.mode ?? 0o644, entry.mtime ?? 0));
    parts.push(entry.data);
    const pad = (BLOCK - (entry.data.length % BLOCK)) % BLOCK;
    if (pad > 0) parts.push(Buffer.alloc(pad, 0));
  }
  parts.push(Buffer.alloc(BLOCK * 2, 0));
  return Buffer.concat(parts);
}

export function gzipTar(entries: TarEntry[]): Buffer {
  // Deterministic: gzip's own header timestamp is zeroed, so the same inputs
  // produce the same bytes and a test can compare them.
  return gzipSync(buildTar(entries), { level: 9 });
}

/* --------------------------------------------------------------------------- *
 * Reading a module folder off disk
 * ------------------------------------------------------------------------ */

function walk(root: string, at: string, out: { rel: string; file: string }[], depth = 0): void {
  if (depth > 6) return;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(at, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const full = path.join(at, entry.name);
    if (entry.isDirectory()) walk(root, full, out, depth + 1);
    else if (entry.isFile()) out.push({ rel: path.relative(root, full).split(path.sep).join("/"), file: full });
  }
}

/** The files of one platform's module, with paths relative to the folder. */
export function moduleFiles(platform: BillingPlatform): { rel: string; file: string }[] {
  if (!platform.folder) return [];
  const root = path.join(/* turbopackIgnore: true */ process.cwd(), platform.folder);
  const out: { rel: string; file: string }[] = [];
  walk(root, root, out);
  return out;
}

/**
 * The archive for one platform: a gzipped tar of its folder, every path prefixed
 * with the folder the README says to copy into the billing software — so
 * `tar xzf letsstreamit-whmcs.tar.gz -C /path/to/whmcs` lands the module exactly
 * where it belongs.
 */
export function moduleArchive(platform: BillingPlatform, mtime = 0): Buffer | null {
  const files = moduleFiles(platform);
  if (files.length === 0) return null;
  const prefix = (platform.target || platform.label).replace(/^<[^>]*>\/?/, "").replace(/\/+$/, "");
  const entries: TarEntry[] = files.map((f) => ({
    name: prefix ? `${prefix}/${f.rel}` : f.rel,
    data: fs.readFileSync(f.file),
    mtime,
  }));
  return gzipTar(entries);
}

export function archiveFileName(platform: BillingPlatform): string {
  return `letsstreamit-${platform.slug}-module.tar.gz`;
}

/** What the admin page lists: the platform, its folder and how big the archive is. */
export type BillingModuleSummary = BillingPlatform & {
  download: boolean;
  files: number;
  bytes: number;
};

export function billingModuleSummaries(): BillingModuleSummary[] {
  return BILLING_PLATFORMS.map((platform) => {
    const files = moduleFiles(platform);
    let bytes = 0;
    for (const f of files) {
      try {
        bytes += fs.statSync(f.file).size;
      } catch {
        /* a file that vanished is simply not counted */
      }
    }
    return { ...platform, download: files.length > 0, files: files.length, bytes };
  });
}
