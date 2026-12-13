/**
 * Read a `text/event-stream` body and hand each JSON `data:` frame to a
 * callback.
 *
 * Every provider (Anthropic, OpenAI, xAI, Gemini, Groq, OpenRouter) sends SSE lines with a
 * JSON payload; only the payload differs, and `streamTextDelta` in
 * `ai-response.ts` reads that. Comment lines (`: keep-alive`), empty frames and
 * `[DONE]` are skipped. A malformed frame is ignored rather than failing the
 * whole answer — a partial sentence is better than an error after half a reply.
 */
export async function readSse(
  body: ReadableStream<Uint8Array>,
  onData: (payload: unknown) => void
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      for (;;) {
        const newline = buffer.indexOf("\n");
        if (newline < 0) break;
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (!data || data === "[DONE]") continue;
        let payload: unknown;
        try {
          payload = JSON.parse(data);
        } catch {
          // A half-written frame is not worth failing an answer over. A callback
          // error (a provider error frame) still stops the read.
          continue;
        }
        onData(payload);
      }
    }
  } finally {
    reader.releaseLock();
  }
}
