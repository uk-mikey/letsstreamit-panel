/**
 * Streaming reader for a `multipart/form-data` upload.
 *
 * The media library accepts files up to 1 GB. `Request.formData()` and
 * `File.arrayBuffer()` both keep the whole body in memory, which can take a
 * small server down, so this reader scans the body chunk by chunk instead:
 * part headers are small, and the file part is handed to a sink while only the
 * boundary-sized tail is kept in memory.
 *
 * The sink decides what to do with each chunk (the upload route writes it to a
 * temporary file and enforces the size and quota limits). Throwing from a sink
 * or malformed input cancels the request stream and propagates the error.
 */

export class MultipartParseError extends Error {
  constructor(message = "Expected multipart form data.") {
    super(message);
    this.name = "MultipartParseError";
  }
}

export type MultipartSink = {
  /** Store (or otherwise consume) the next bytes of the file part. */
  write(chunk: Uint8Array): Promise<void> | void;
  /** The file part ended cleanly. */
  end?(): Promise<void> | void;
};

export type MultipartFile = {
  fileName: string;
  contentType: string | null;
};

export type MultipartHandlers = {
  /**
   * Called once, for the first part named "file" that carries a filename.
   * Return a sink to store its bytes, or null to skip it.
   */
  onFile: (file: MultipartFile) => Promise<MultipartSink | null> | MultipartSink | null;
};

const CRLF = Buffer.from("\r\n");
const HEADER_END = Buffer.from("\r\n\r\n");
const BOUNDARY_END = Buffer.from("--");
const MAX_HEADER_BYTES = 64 * 1024;
const MAX_PREAMBLE_BYTES = 64 * 1024;
const MAX_PARTS = 64;

/**
 * The boundary from a multipart/form-data Content-Type, or null when the header
 * is missing, names another media type, or carries an unusable boundary.
 */
export function multipartBoundary(contentType: string | null): string | null {
  if (!contentType) return null;
  const mediaType = contentType.split(";")[0].trim().toLowerCase();
  if (mediaType !== "multipart/form-data") return null;
  const match = /;\s*boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  const boundary = (match?.[1] ?? match?.[2] ?? "").trim();
  if (!boundary || boundary.length > 200 || /[\r\n]/.test(boundary)) return null;
  return boundary;
}

/** A byte reader that keeps only the bytes the scanner has not handled yet. */
class StreamCursor {
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  private buffer: Buffer = Buffer.alloc(0);
  private ended = false;

  constructor(body: ReadableStream<Uint8Array>) {
    this.reader = body.getReader();
  }

  private async pull(): Promise<void> {
    if (this.ended) return;
    const { done, value } = await this.reader.read();
    if (done) {
      this.ended = true;
      return;
    }
    if (value && value.byteLength > 0) {
      const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
      this.buffer = this.buffer.length > 0 ? Buffer.concat([this.buffer, chunk]) : chunk;
    }
  }

  /** Exactly `count` bytes, or null when the stream ends first. */
  async readExact(count: number): Promise<Buffer | null> {
    while (this.buffer.length < count && !this.ended) await this.pull();
    if (this.buffer.length < count) return null;
    const out = Buffer.from(this.buffer.subarray(0, count));
    this.buffer =
      this.buffer.length === count ? Buffer.alloc(0) : Buffer.from(this.buffer.subarray(count));
    return out;
  }

  /**
   * Feed bytes to `onData` until `delimiter` is found, keeping at most
   * `delimiter.length - 1` bytes back so a boundary split across chunks is
   * still found. Returns false when the stream ends before the delimiter.
   */
  async consumeUntil(
    delimiter: Buffer,
    onData: (chunk: Buffer) => Promise<void> | void,
    maxBytes?: number
  ): Promise<boolean> {
    const keep = delimiter.length - 1;
    let seen = 0;
    for (;;) {
      const at = this.buffer.indexOf(delimiter);
      if (at !== -1) {
        if (at > 0) {
          await onData(this.buffer.subarray(0, at));
          seen += at;
          if (maxBytes !== undefined && seen > maxBytes) throw new MultipartParseError();
        }
        const next = at + delimiter.length;
        this.buffer = this.buffer.length === next ? Buffer.alloc(0) : Buffer.from(this.buffer.subarray(next));
        return true;
      }
      const emit = this.buffer.length - keep;
      if (emit > 0) {
        await onData(this.buffer.subarray(0, emit));
        seen += emit;
        if (maxBytes !== undefined && seen > maxBytes) throw new MultipartParseError();
        this.buffer = Buffer.from(this.buffer.subarray(emit));
      }
      if (this.ended) return false;
      await this.pull();
    }
  }

  /**
   * Like `consumeUntil`, but only accepts a delimiter followed by CRLF (the
   * next part) or `--` (the closing boundary). The delimiter's trailing bytes
   * are left unread for the caller. Bytes that merely look like the boundary
   * inside the file are passed through untouched.
   */
  async consumePart(
    delimiter: Buffer,
    onData: (chunk: Buffer) => Promise<void> | void
  ): Promise<boolean> {
    const keep = delimiter.length - 1;
    for (;;) {
      let found = -1;
      let needMoreAt = -1;
      let scan = 0;
      while (scan <= this.buffer.length - delimiter.length) {
        const at = this.buffer.indexOf(delimiter, scan);
        if (at === -1) break;
        const after = at + delimiter.length;
        if (this.buffer.length < after + 2) {
          if (!this.ended) {
            needMoreAt = at;
            break;
          }
          break;
        }
        const a = this.buffer[after];
        const b = this.buffer[after + 1];
        if ((a === 0x0d && b === 0x0a) || (a === 0x2d && b === 0x2d)) {
          found = at;
          break;
        }
        scan = at + 1;
      }
      if (found !== -1) {
        if (found > 0) await onData(this.buffer.subarray(0, found));
        const next = found + delimiter.length;
        this.buffer = this.buffer.length === next ? Buffer.alloc(0) : Buffer.from(this.buffer.subarray(next));
        return true;
      }
      if (needMoreAt !== -1) {
        await this.pull();
        continue;
      }
      const emit = this.buffer.length - keep;
      if (emit > 0) {
        await onData(this.buffer.subarray(0, emit));
        this.buffer = Buffer.from(this.buffer.subarray(emit));
      }
      if (this.ended) return false;
      await this.pull();
    }
  }

  /** Consume a small epilogue, or cancel the stream if the client sends more. */
  async drain(limit = 64 * 1024): Promise<void> {
    let seen = this.buffer.length;
    this.buffer = Buffer.alloc(0);
    try {
      while (!this.ended && seen <= limit) {
        const { done, value } = await this.reader.read();
        if (done) {
          this.ended = true;
          break;
        }
        seen += value?.byteLength ?? 0;
      }
    } catch {
      /* the upload is already complete; a trailing read error is harmless */
    }
    if (!this.ended) await this.cancel();
  }

  async cancel(): Promise<void> {
    try {
      await this.reader.cancel();
    } catch {
      /* the stream may already be closed */
    }
    this.ended = true;
  }

  release(): void {
    try {
      this.reader.releaseLock();
    } catch {
      /* already released */
    }
  }
}

function dispositionParam(value: string, key: string): string | null {
  const quoted = new RegExp(`(?:^|;)\\s*${key}="((?:[^"\\\\]|\\\\.)*)"`, "i").exec(value);
  if (quoted) return quoted[1].replace(/\\(.)/g, "$1");
  const bare = new RegExp(`(?:^|;)\\s*${key}=([^;\\s]+)`, "i").exec(value);
  return bare ? bare[1].trim() : null;
}

function parsePartHeaders(block: Buffer): {
  name: string | null;
  fileName: string | null;
  contentType: string | null;
} {
  let name: string | null = null;
  let fileName: string | null = null;
  let contentType: string | null = null;
  for (const line of block.toString("utf8").split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (key === "content-disposition") {
      name = dispositionParam(value, "name");
      fileName = dispositionParam(value, "filename");
    } else if (key === "content-type") {
      contentType = value;
    }
  }
  return { name, fileName, contentType };
}

/**
 * Stream the first file part of a multipart/form-data body.
 *
 * Returns the file's name and type, or null when the form has no file part.
 * Throws MultipartParseError for a missing boundary, malformed headers, a
 * missing closing boundary, or any error the sink itself throws.
 */
export async function readMultipartFile(
  body: ReadableStream<Uint8Array> | null,
  contentType: string | null,
  handlers: MultipartHandlers
): Promise<MultipartFile | null> {
  const boundary = multipartBoundary(contentType);
  if (!body || !boundary) throw new MultipartParseError();

  const cursor = new StreamCursor(body);
  const start = Buffer.from(`--${boundary}`);
  const delimiter = Buffer.from(`\r\n--${boundary}`);
  let file: MultipartFile | null = null;

  try {
    // Skip the optional preamble and consume the opening boundary.
    if (!(await cursor.consumeUntil(start, () => {}, MAX_PREAMBLE_BYTES))) {
      throw new MultipartParseError();
    }
    const opening = await cursor.readExact(2);
    if (!opening) throw new MultipartParseError();
    if (opening.equals(BOUNDARY_END)) {
      await cursor.drain();
      return null;
    }
    if (!opening.equals(CRLF)) throw new MultipartParseError();

    for (let parts = 0; parts < MAX_PARTS; parts += 1) {
      let headerBytes = 0;
      const headerChunks: Buffer[] = [];
      const gotHeaders = await cursor.consumeUntil(
        HEADER_END,
        (chunk) => {
          headerBytes += chunk.length;
          if (headerBytes > MAX_HEADER_BYTES) throw new MultipartParseError();
          headerChunks.push(Buffer.from(chunk));
        }
      );
      if (!gotHeaders) throw new MultipartParseError();
      const part = parsePartHeaders(Buffer.concat(headerChunks));

      let sink: MultipartSink | null = null;
      if (!file && part.name === "file" && part.fileName !== null) {
        file = { fileName: part.fileName, contentType: part.contentType };
        sink = await handlers.onFile(file);
      }

      const gotContent = await cursor.consumePart(delimiter, async (chunk) => {
        if (sink) await sink.write(chunk);
      });
      if (!gotContent) throw new MultipartParseError();
      if (sink?.end) await sink.end();

      const suffix = await cursor.readExact(2);
      if (!suffix) throw new MultipartParseError();
      if (suffix.equals(CRLF)) continue;
      if (suffix.equals(BOUNDARY_END)) {
        await cursor.drain();
        return file;
      }
      throw new MultipartParseError();
    }
    throw new MultipartParseError();
  } catch (err) {
    await cursor.cancel();
    throw err;
  } finally {
    cursor.release();
  }
}
