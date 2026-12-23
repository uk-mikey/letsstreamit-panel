#!/usr/bin/env tsx
/**
 * Streaming multipart reader checks for the media upload route.
 *
 *   npx tsx scripts/verify-media-upload.ts
 *
 * The media upload accepts files up to 1 GB, so the route cannot use
 * `req.formData()` or `file.arrayBuffer()`: both keep the whole file in memory.
 * These checks pin the streaming reader that replaced them: real FormData bodies,
 * boundaries split at every possible chunk edge, file bytes that look like a
 * boundary but are not, extra fields, missing/truncated parts, and sink errors.
 * No database or running panel is needed.
 */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  MultipartParseError,
  multipartBoundary,
  readMultipartFile,
  type MultipartSink,
} from "../src/lib/multipart-stream";
import {
  cleanupAbandonedUploads,
  dirUsageBytes,
  isUploadTempName,
  markUploadTempActive,
  mediaBudget,
  unmarkUploadTempActive,
} from "../src/lib/media-guard";

let checks = 0;
let failures = 0;

function check(name: string, ok: boolean, detail?: unknown) {
  checks += 1;
  if (ok) console.log(`  PASS  ${name}`);
  else {
    failures += 1;
    console.log(`  FAIL  ${name}${detail === undefined ? "" : `  ${JSON.stringify(detail)}`}`);
  }
}

function section(title: string) {
  console.log(`\n${title}`);
}

function streamOf(buffer: Buffer, chunkSize: number): ReadableStream<Uint8Array> {
  let offset = 0;
  return new ReadableStream({
    pull(controller) {
      if (offset >= buffer.length) {
        controller.close();
        return;
      }
      const end = Math.min(buffer.length, offset + chunkSize);
      controller.enqueue(new Uint8Array(buffer.subarray(offset, end)));
      offset = end;
    },
  });
}

type Part = { name: string; filename?: string; type?: string; data: Buffer | string };

function buildMultipart(boundary: string, parts: Part[]): Buffer {
  const chunks: Buffer[] = [];
  for (const part of parts) {
    chunks.push(Buffer.from(`--${boundary}\r\n`));
    const filename = part.filename === undefined ? "" : `; filename="${part.filename}"`;
    chunks.push(Buffer.from(`Content-Disposition: form-data; name="${part.name}"${filename}\r\n`));
    if (part.type) chunks.push(Buffer.from(`Content-Type: ${part.type}\r\n`));
    chunks.push(Buffer.from("\r\n"));
    chunks.push(Buffer.isBuffer(part.data) ? part.data : Buffer.from(part.data));
    chunks.push(Buffer.from("\r\n"));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return Buffer.concat(chunks);
}

async function sha256(data: Uint8Array): Promise<string> {
  return createHash("sha256").update(data).digest("hex");
}

async function main() {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "lst-upload-test-"));

  async function readFile(
    body: ReadableStream<Uint8Array> | null,
    contentType: string | null,
    tempName: string,
    opts: { failAfter?: number; onWrite?: (bytes: number) => void } = {}
  ): Promise<{ file: { fileName: string; contentType: string | null } | null; bytes: number; hash: string }> {
    const dest = path.join(tempRoot, tempName);
    const handle = await fs.open(dest, "wx", 0o600);
    const hash = createHash("sha256");
    let bytes = 0;
    const sink: MultipartSink = {
      async write(chunk) {
        if (opts.failAfter !== undefined && bytes + chunk.length > opts.failAfter) {
          throw new Error("sink refused the chunk");
        }
        await handle.write(chunk);
        hash.update(chunk);
        bytes += chunk.length;
        opts.onWrite?.(bytes);
      },
      async end() {
        await handle.close();
      },
    };
    try {
      const file = await readMultipartFile(body, contentType, { onFile: () => sink });
      return { file, bytes, hash: hash.digest("hex") };
    } finally {
      await handle.close().catch(() => {});
    }
  }

  try {
    section("Boundary and Content-Type parsing");
    check("an unquoted boundary is read", multipartBoundary("multipart/form-data; boundary=abc123") === "abc123");
    check(
      "a quoted boundary is read",
      multipartBoundary('multipart/form-data; boundary="abc 123"') === "abc 123"
    );
    check("another media type is refused", multipartBoundary("application/json") === null);
    check("a missing boundary is refused", multipartBoundary("multipart/form-data") === null);
    check("no Content-Type is refused", multipartBoundary(null) === null);

    section("A real FormData body");
    if (typeof FormData === "undefined" || typeof Response === "undefined") {
      console.log("  skip  FormData globals are not available in this Node.js");
    } else {
      const audio = Buffer.concat([
        Buffer.from("ID3\u0003\u0000\u0000\u0000\u0000\u0000\u0000", "latin1"),
        Buffer.from("track-bytes-\r\n--not-the-boundary\r\n", "latin1"),
      ]);
      const form = new FormData();
      form.append("note", "ignored field");
      form.append("file", new Blob([new Uint8Array(audio)], { type: "audio/mpeg" }), "From Form Data.mp3");
      form.append("after", "another ignored field");
      const response = new Response(form);
      const contentType = response.headers.get("content-type");
      const result = await readFile(response.body, contentType, "formdata.part");
      check("the file part is found in a browser-shaped form", result.file?.fileName === "From Form Data.mp3", result.file);
      check("its type is kept", result.file?.contentType === "audio/mpeg", result.file?.contentType);
      check("every uploaded byte is stored", result.bytes === audio.length && result.hash === (await sha256(audio)), result.bytes);
    }

    section("Chunk boundaries and boundary-like file content");
    const boundary = "----LetsStreamItBoundary7MA4YWxkTrZu0gW";
    const ctype = `multipart/form-data; boundary=${boundary}`;
    const audio = Buffer.concat([
      Buffer.from("ID3\u0003\u0000\u0000\u0000\u0000\u0000\u0000", "latin1"),
      Buffer.from("\r\n--almost-boundary\r\n", "latin1"),
      Buffer.alloc(4096, 0x41),
      Buffer.from(`\r\n--${boundary.slice(0, -1)}X\r\n`, "latin1"),
      // The exact delimiter, but followed by text instead of CRLF or --.
      Buffer.from(`\r\n--${boundary}X\r\n`, "latin1"),
      Buffer.from("last bytes", "latin1"),
    ]);
    const body = buildMultipart(boundary, [
      { name: "title", data: "A title" },
      { name: "file", filename: "Chunk Test.flac", type: "audio/flac", data: audio },
      { name: "note", data: "after the file" },
    ]);
    const expectedHash = await sha256(audio);
    // One-byte chunks split every boundary and header at every possible point.
    for (const chunkSize of [1, 2, 3, 7, 16, 64, body.length]) {
      const result = await readFile(streamOf(body, chunkSize), ctype, `chunks-${chunkSize}.part`);
      check(
        `chunk size ${chunkSize}: file name, size and bytes are exact`,
        result.file?.fileName === "Chunk Test.flac" &&
          result.file?.contentType === "audio/flac" &&
          result.bytes === audio.length &&
          result.hash === expectedHash,
        result
      );
    }

    section("Refusals keep the route's error shape");
    const badBodies: Array<[string, ReadableStream<Uint8Array> | null, string | null]> = [
      ["a missing body", null, ctype],
      ["a non-multipart Content-Type", streamOf(Buffer.from("hello"), 4), "application/json"],
      ["a missing boundary in the header", streamOf(body, 64), "multipart/form-data"],
      ["a body cut off before the closing boundary", streamOf(body.subarray(0, body.length - 4), 64), ctype],
      ["a body that never starts with the boundary", streamOf(Buffer.from("--wrong\r\n\r\n"), 8), ctype],
    ];
    for (const [name, stream, type] of badBodies) {
      let error: unknown;
      try {
        await readFile(stream, type, `${name.replace(/[^a-z0-9]+/gi, "-")}.part`);
      } catch (err) {
        error = err;
      }
      check(name, error instanceof MultipartParseError, (error as Error)?.message);
    }

    section("Fields, missing files and sink errors");
    const noFile = buildMultipart(boundary, [
      { name: "note", data: "no file here" },
      { name: "file", data: "a text field, not a file" },
    ]);
    const noFileResult = await readFile(streamOf(noFile, 16), ctype, "no-file.part");
    check("a form without a file part returns null", noFileResult.file === null && noFileResult.bytes === 0);

    const secondBoundary = "----SecondBoundary";
    const withSinkError = buildMultipart(secondBoundary, [
      { name: "file", filename: "broken.mp3", data: Buffer.alloc(200, 0x42) },
    ]);
    let sinkError: unknown;
    try {
      await readFile(streamOf(withSinkError, 9), `multipart/form-data; boundary=${secondBoundary}`, "sink-error.part", {
        failAfter: 50,
      });
    } catch (err) {
      sinkError = err;
    }
    check("a sink refusal stops the read and reaches the caller", (sinkError as Error)?.message === "sink refused the chunk");

    section("The reader does not accumulate a large file");
    const bigBoundary = "----BigStreamBoundary";
    const bigContentType = `multipart/form-data; boundary=${bigBoundary}`;
    const totalBytes = 24 * 1024 * 1024;
    const head = Buffer.from("ID3\u0003\u0000\u0000\u0000\u0000\u0000\u0000", "latin1");
    const prefix = Buffer.from(
      `--${bigBoundary}\r\nContent-Disposition: form-data; name="file"; filename="big.mp3"\r\nContent-Type: audio/mpeg\r\n\r\n`,
      "latin1"
    );
    const suffix = Buffer.from(`\r\n--${bigBoundary}--\r\n`, "latin1");
    let sent = 0;
    let prefixSent = false;
    let pulled = 0;
    let written = 0;
    let maxLag = 0;
    const chunk = Buffer.alloc(64 * 1024, 0x43);
    const bigStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        // prefix, then 24 MB in 64 KB chunks, then suffix
        if (!prefixSent) {
          prefixSent = true;
          pulled += prefix.length;
          controller.enqueue(new Uint8Array(prefix));
          return;
        }
        if (sent < totalBytes) {
          const size = Math.min(chunk.length, totalBytes - sent);
          const piece = sent === 0 ? Buffer.concat([head, chunk.subarray(0, size - head.length)]) : chunk.subarray(0, size);
          sent += size;
          pulled += size;
          maxLag = Math.max(maxLag, pulled - written);
          controller.enqueue(new Uint8Array(piece));
          return;
        }
        pulled += suffix.length;
        controller.enqueue(new Uint8Array(suffix));
        controller.close();
      },
    });
    const bigResult = await readFile(bigStream, bigContentType, "big.part", {
      onWrite: (bytes) => {
        written = bytes;
      },
    });
    check(
      "a 24 MB upload streams through with the exact size",
      bigResult.file?.fileName === "big.mp3" && bigResult.bytes === totalBytes,
      { file: bigResult.file, bytes: bigResult.bytes }
    );
    // The parser writes each chunk before pulling the next, keeping at most a
    // chunk plus the boundary tail in memory. If it buffered the whole stream,
    // the gap between bytes pulled and bytes written would reach 24 MB.
    check("bytes read stay close to bytes written (no whole-file buffer)", maxLag < 512 * 1024, `${maxLag} bytes`);

    section("Abandoned upload temp files");
    const cleanupDir = path.join(tempRoot, "station-media");
    await fs.mkdir(path.join(cleanupDir, "nested"), { recursive: true });
    const keepFile = path.join(cleanupDir, "keep.mp3");
    const deadFile = path.join(cleanupDir, ".upload-crashed.part");
    const activeFile = path.join(cleanupDir, ".upload-active.part");
    const nestedDeadFile = path.join(cleanupDir, "nested", ".upload-nested.part");
    const unrelatedPart = path.join(cleanupDir, "song.part");
    await fs.writeFile(keepFile, Buffer.alloc(100, 0x11));
    await fs.writeFile(deadFile, Buffer.alloc(500, 0x22));
    await fs.writeFile(activeFile, Buffer.alloc(700, 0x33));
    await fs.writeFile(nestedDeadFile, Buffer.alloc(300, 0x44));
    await fs.writeFile(unrelatedPart, Buffer.alloc(50, 0x55));
    check("the temp-name pattern matches .upload-*.part only", isUploadTempName(".upload-abc.part") &&
      !isUploadTempName("song.part") && !isUploadTempName(".upload-abc.mp3") &&
      !isUploadTempName(".hidden.part"));
    check(
      "hidden upload temp files do not count in directory usage",
      dirUsageBytes(cleanupDir) === 150,
      dirUsageBytes(cleanupDir)
    );
    markUploadTempActive(activeFile);
    const removed = cleanupAbandonedUploads(cleanupDir);
    check(
      "cleanup removes abandoned temp files, including nested ones",
      removed === 2 && !existsSync(deadFile) && !existsSync(nestedDeadFile),
      { removed, dead: existsSync(deadFile), nested: existsSync(nestedDeadFile) }
    );
    check(
      "cleanup keeps an active upload and non-temp files",
      existsSync(activeFile) && existsSync(keepFile) && existsSync(unrelatedPart)
    );
    unmarkUploadTempActive(activeFile);
    check("cleanup removes the temp file after its upload ends", cleanupAbandonedUploads(cleanupDir) === 1 && !existsSync(activeFile));

    const budgetDir = path.join(tempRoot, "budget-media");
    await fs.mkdir(budgetDir, { recursive: true });
    await fs.writeFile(path.join(budgetDir, "track.mp3"), Buffer.alloc(200, 0x66));
    await fs.writeFile(path.join(budgetDir, ".upload-killed.part"), Buffer.alloc(900, 0x77));
    const budget = await mediaBudget(budgetDir, 100);
    check(
      "a quota measurement removes abandoned temp files and does not count them",
      budget.usedBytes === 200 && !existsSync(path.join(budgetDir, ".upload-killed.part")),
      { usedBytes: budget.usedBytes, tempExists: existsSync(path.join(budgetDir, ".upload-killed.part")) }
    );

    console.log(`\n${checks} checks · ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
    process.exitCode = failures === 0 ? 0 : 1;
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("verify-media-upload failed:", err);
  process.exit(1);
});
