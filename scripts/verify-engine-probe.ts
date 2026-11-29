#!/usr/bin/env tsx
/**
 * Engines · what `probeEngine` says about an engine binary, and what the start
 * path tells an operator to do about it.
 *
 * The mistakes this pins are invisible until an operator hits them: a binary
 * that is on disk but not executable is not "not installed", and a 32-bit ELF
 * whose loader is absent cannot start even though the file and its executable
 * bit are both fine. A 64-bit ELF must never be read as 32-bit (the kernel
 * resolves its own loader), and an absent path must stay the one "missing"
 * case.
 *
 * The ELFs are synthetic on purpose: no engine has to be installed to run this,
 * and every state is produced exactly, including a loader path that cannot
 * exist. ICECAST_BIN and SHOUTCAST_BIN are pointed at those files before the
 * module is imported, because `BIN` is read once at load; only the refusal
 * branch of `startEngine` runs, so no database is needed.
 *
 *   npx tsx scripts/verify-engine-probe.ts
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ELF_MAGIC = [0x7f, 0x45, 0x4c, 0x46];

/** A minimal 32-bit little-endian ELF whose only program header is PT_INTERP. */
function elf32(interpreter: string): Buffer {
  const interp = Buffer.from(`${interpreter}\0`, "utf8");
  const header = Buffer.alloc(52);
  header.set(ELF_MAGIC, 0);
  header[4] = 1; // ELFCLASS32
  header[5] = 1; // little-endian
  header[6] = 1; // EV_CURRENT
  header.writeUInt16LE(2, 16); // ET_EXEC
  header.writeUInt16LE(3, 18); // EM_386
  header.writeUInt32LE(1, 20); // e_version
  header.writeUInt32LE(52, 28); // e_phoff, right after the header
  header.writeUInt16LE(52, 40); // e_ehsize
  header.writeUInt16LE(32, 42); // e_phentsize
  header.writeUInt16LE(1, 44); // e_phnum

  const phdr = Buffer.alloc(32);
  phdr.writeUInt32LE(3, 0); // PT_INTERP
  phdr.writeUInt32LE(84, 4); // p_offset, right after the program header table
  phdr.writeUInt32LE(interp.length, 16); // p_filesz
  phdr.writeUInt32LE(interp.length, 20); // p_memsz
  phdr.writeUInt32LE(4, 24); // PF_R
  phdr.writeUInt32LE(1, 28); // p_align

  return Buffer.concat([header, phdr, interp]);
}

/** The same shape as a 64-bit ELF: the probe must leave it to the kernel. */
function elf64(interpreter: string): Buffer {
  const interp = Buffer.from(`${interpreter}\0`, "utf8");
  const header = Buffer.alloc(64);
  header.set(ELF_MAGIC, 0);
  header[4] = 2; // ELFCLASS64
  header[5] = 1; // little-endian
  header[6] = 1; // EV_CURRENT
  header.writeUInt16LE(2, 16); // ET_EXEC
  header.writeUInt16LE(62, 18); // EM_X86_64
  header.writeUInt32LE(1, 20); // e_version
  header.writeBigUInt64LE(BigInt(64), 32); // e_phoff
  header.writeUInt16LE(64, 52); // e_ehsize
  header.writeUInt16LE(56, 54); // e_phentsize
  header.writeUInt16LE(1, 56); // e_phnum

  const phdr = Buffer.alloc(56);
  phdr.writeUInt32LE(3, 0); // PT_INTERP
  phdr.writeUInt32LE(4, 4); // PF_R
  phdr.writeBigUInt64LE(BigInt(120), 8); // p_offset
  phdr.writeBigUInt64LE(BigInt(interp.length), 32); // p_filesz
  phdr.writeBigUInt64LE(BigInt(interp.length), 40); // p_memsz
  phdr.writeBigUInt64LE(BigInt(1), 48); // p_align

  return Buffer.concat([header, phdr, interp]);
}

async function main(): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lss-engine-probe-"));
  try {
    /** `mode` is applied after the write: the umask would otherwise mask it. */
    const write = (name: string, data: Buffer, mode: number): string => {
      const file = path.join(dir, name);
      fs.writeFileSync(file, data);
      fs.chmodSync(file, mode);
      return file;
    };

    // The runnable case: a 32-bit binary whose loader exists and is executable.
    const loader = write("ld-linux.so.2", Buffer.from("not a real loader\n"), 0o755);
    const installed32 = write("sc_serv-32", elf32(loader), 0o755);

    // The same file after a copy, an archive or an upload dropped its mode.
    const copy = write("icecast-copy", elf32(loader), 0o644);

    // The legacy case: the file runs, the loader it names does not exist.
    const absentLoader = path.join(dir, "no-such-prefix", "ld-linux.so.2");
    const needsLoader = write("sc_serv-no-loader", elf32(absentLoader), 0o755);

    // A loader present without its executable bit fails exactly like an absent one.
    const loaderNoExec = write("ld-linux-noexec.so.2", Buffer.from("loader\n"), 0o644);
    const needsChmod = write("icecast-loader-noexec", elf32(loaderNoExec), 0o755);

    // A 64-bit ELF is never parsed as 32-bit, so its PT_INTERP is not probed —
    // the path below does not exist and must not turn the binary unavailable.
    const sixtyFour = write("icecast-64", elf64("/lib64/ld-linux-x86-64.so.2"), 0o755);

    // The one case that is allowed to say "not installed".
    const absent = path.join(dir, "never-installed");

    // `BIN` is read once at import, so the generic engines must be pointed at
    // the synthetic files before the module loads.
    process.env.ICECAST_BIN = needsLoader;
    process.env.SHOUTCAST_BIN = absent;
    const { probeEngine, startEngine } = await import("../src/lib/streams");

    assert.deepEqual(probeEngine(installed32), { trouble: null, interpreter: loader });
    console.log("  PASS  a 32-bit ELF with an executable loader is runnable");

    assert.deepEqual(probeEngine(copy), { trouble: "not-executable" });
    console.log('  PASS  a present but non-executable binary is not "missing"');

    assert.deepEqual(probeEngine(needsLoader), {
      trouble: "missing-loader",
      interpreter: absentLoader,
    });
    console.log("  PASS  a missing 32-bit loader is reported, with its path");

    assert.deepEqual(probeEngine(needsChmod), {
      trouble: "missing-loader",
      interpreter: loaderNoExec,
    });
    console.log("  PASS  a loader without its executable bit is the same failure");

    assert.equal(probeEngine(sixtyFour).trouble, null);
    assert.equal(probeEngine(sixtyFour).interpreter, undefined);
    console.log("  PASS  a 64-bit ELF is left to the kernel");

    assert.deepEqual(probeEngine(absent), { trouble: "missing" });
    console.log('  PASS  an absent path is the only "missing" case');

    // The generic start path must not fall back to "not installed" when the
    // 32-bit loader is the one thing missing.
    const needsLoaderStart = await startEngine({ engine: "icecast" } as never);
    if (needsLoaderStart.ok) throw new Error("a binary without its loader must not start");
    assert.match(needsLoaderStart.error, /cannot run/);
    assert.ok(needsLoaderStart.error.includes(absentLoader), needsLoaderStart.error);
    assert.ok(needsLoaderStart.error.includes("libc6-i386"), needsLoaderStart.error);
    assert.ok(needsLoaderStart.error.includes("ICECAST_BIN"), needsLoaderStart.error);
    console.log("  PASS  the start path names the missing 32-bit loader");

    // Missing stays missing: the distinction must not swallow the old answer.
    const absentStart = await startEngine({ engine: "shoutcast" } as never);
    if (absentStart.ok) throw new Error("an absent binary must not start");
    assert.match(absentStart.error, /not installed/);
    console.log('  PASS  an absent binary still says "not installed"');

    console.log("\nEngine probe checks passed");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
