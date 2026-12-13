import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Project-relative paths that make up a distributable source tree. Everything
 * the installer needs to build the panel — the explicit allow-list means no
 * env files, data directories or build artifacts can ever end up in the
 * archive.
 */
const ENTRIES = [
  "src",
  "public",
  // `prebuild` runs scripts/build-source-archive.ts, so the installer's tarball
  // must carry it (and the rest of the project's tooling) to build on a host.
  "scripts",
  "drizzle",
  "package.json",
  "package-lock.json",
  "tsconfig.json",
  "next.config.ts",
  "next-env.d.ts",
  "postcss.config.mjs",
  "eslint.config.mjs",
  "drizzle.config.ts",
  "README.md",
  "SECURITY-AUDIT.md",
  "AGENTS.md",
  "CLAUDE.md",
  ".gitignore",
];

/**
 * Development-only checks and diagnostics under scripts/. They are not needed
 * to build or run an installed panel, and leaving them out keeps the install
 * tarball small enough for the hosted /source mirror. The build tooling
 * (prebuild.mjs, build-source-archive.ts) stays in.
 */
function developmentOnly(rel: string): boolean {
  if (!rel.startsWith("scripts/")) return false;
  const name = rel.slice("scripts/".length);
  return !name.includes("/") && /^(verify-|_diag-).*\.ts$/.test(name);
}

/** Belt-and-braces excludes if a directory ever grows one of these. */
const EXCLUDES = new Set([
  "node_modules",
  ".next",
  ".git",
  ".data",
  "isolate",
  ".vly-run",
  "panel.log",
  "panel.pid",
  // The build-time copy of this archive (public/source.tar.gz) is written by
  // scripts/build-source-archive.ts through this same route; it must not end
  // up inside itself.
  "source.tar.gz",
]);

// ---------------------------------------------------------------------------
// Minimal POSIX/ustar tar writer.
//
// The hosting runtime image ships no `tar` binary, so shelling out fails with
// ENOENT. Building the archive in-process keeps /source working everywhere the
// app itself runs — no external tools required.
// ---------------------------------------------------------------------------

const BLOCK = 512;

/** Octal field: digits, zero-padded, terminated with NUL. */
function octal(value: number, length: number): string {
  return value.toString(8).padStart(length - 1, "0") + "\0";
}

/** Split a long path into ustar name (<=100) + prefix (<=155) at a slash. */
function splitName(name: string): { name: string; prefix: string } {
  if (Buffer.byteLength(name) <= 100) return { name, prefix: "" };
  const bytes = Buffer.from(name, "utf8");
  let cut = -1;
  // Walk backwards to find a slash that leaves a <=100-byte name.
  for (let i = bytes.length - 1; i >= 0; i--) {
    if (bytes[i] === 0x2f /* / */ && bytes.length - i - 1 <= 100) {
      cut = i;
      break;
    }
  }
  if (cut <= 0) return { name: name.slice(-100), prefix: "" };
  return {
    name: bytes.subarray(cut + 1).toString("utf8"),
    prefix: bytes.subarray(0, cut).toString("utf8"),
  };
}

function header(name: string, size: number, mode: number, type: string, mtime: number): Buffer {
  const buf = Buffer.alloc(BLOCK);
  const { name: nm, prefix } = splitName(name);
  buf.write(nm, 0, 100, "utf8");
  buf.write(octal(mode, 8), 100, 8, "utf8");
  buf.write(octal(0, 8), 108, 8, "utf8"); // uid
  buf.write(octal(0, 8), 116, 8, "utf8"); // gid
  buf.write(octal(size, 12), 124, 12, "utf8");
  buf.write(octal(mtime, 12), 136, 12, "utf8");
  buf.write("        ", 148, 8, "utf8"); // checksum placeholder (8 spaces)
  buf.write(type, 156, 1, "utf8");
  buf.write("ustar\0", 257, 6, "utf8");
  buf.write("00", 263, 2, "utf8");
  buf.write("root", 265, 32, "utf8");
  buf.write("root", 297, 32, "utf8");
  buf.write(prefix, 345, 155, "utf8");

  let sum = 0;
  for (const byte of buf) sum += byte;
  buf.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "utf8");
  return buf;
}

/** A file entry: header + content padded to a 512-byte boundary. */
function fileEntry(name: string, content: Buffer, mtime: number): Buffer[] {
  const padded = Buffer.alloc(Math.ceil(content.length / BLOCK) * BLOCK);
  content.copy(padded);
  return [header(name, content.length, 0o644, "0", mtime), padded];
}

/** A directory entry: header with typeflag '5' and no content. */
function dirEntry(name: string, mtime: number): Buffer {
  return header(name.endsWith("/") ? name : name + "/", 0, 0o755, "5", mtime);
}

/** Walk one allow-listed path, appending entries in stable (sorted) order. */
function collect(abs: string, rel: string, out: Buffer[]): void {
  const base = rel.split("/").pop() ?? rel;
  if (EXCLUDES.has(base)) return;
  if (developmentOnly(rel)) return;

  let st;
  try {
    st = statSync(abs);
  } catch {
    return;
  }
  const mtime = Math.floor(st.mtimeMs / 1000);

  if (st.isDirectory()) {
    out.push(dirEntry(rel, mtime));
    let children: string[] = [];
    try {
      children = readdirSync(abs).sort();
    } catch {
      return;
    }
    for (const child of children) {
      collect(join(abs, child), `${rel}/${child}`, out);
    }
    return;
  }
  if (st.isFile()) {
    try {
      out.push(...fileEntry(rel, readFileSync(abs), mtime));
    } catch {
      /* unreadable file — skip rather than fail the whole archive */
    }
  }
}

function buildTarball(root: string): Buffer {
  const blocks: Buffer[] = [];
  for (const entry of ENTRIES) {
    const abs = join(/* turbopackIgnore: true */ root, entry);
    if (existsSync(/* turbopackIgnore: true */ abs)) collect(abs, entry, blocks);
  }
  // Two zero blocks terminate the archive.
  blocks.push(Buffer.alloc(BLOCK), Buffer.alloc(BLOCK));
  return gzipSync(Buffer.concat(blocks));
}

/**
 * The panel serves its own source as a gzip tarball so a fresh server can
 * install without git: `curl -fsSL https://<panel>/source | tar -xz`.
 * The one-line installer downloads this into APP_DIR by default.
 */
export async function GET(req: Request) {
  const root = process.cwd();
  if (!existsSync(join(root, "package.json"))) {
    // A Worker bundle has no project tree to archive. `prebuild` writes the
    // same tarball to public/source.tar.gz, so send the caller there —
    // install.sh downloads with `curl -fsSL`, which follows the redirect.
    return Response.redirect(new URL("/source.tar.gz", req.url), 307);
  }

  try {
    const archive = buildTarball(root);
    return new Response(new Uint8Array(archive), {
      status: 200,
      headers: {
        "content-type": "application/gzip",
        "content-disposition": 'attachment; filename="letsstreamit-source.tar.gz"',
        "cache-control": "no-store",
      },
    });
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 500 });
  }
}
