/**
 * Bounded request bodies for the public endpoints.
 *
 * Next's App Router gives a route handler no body-size limit: `await req.json()`
 * buffers whatever the caller sends. On an authenticated admin route that is a
 * small problem; on a public one it is a memory-pressure lever, so every public
 * route that reads a body reads it through here.
 *
 * The failure shapes are deliberately distinct — 413 for too big, 400 for
 * malformed — because "your client sent 40 MB" and "your JSON is broken" are
 * different bugs for whoever is integrating.
 */

/** Public forms (sign-in, newsletter, support, requests, votes) are tiny. */
export const FORM_BODY_LIMIT = 16 * 1024;
/** Webhook payloads (a call transcript, a Stripe event) are larger but still bounded. */
export const WEBHOOK_BODY_LIMIT = 256 * 1024;

export type BodyRead<T> = { ok: true; body: T } | { ok: false; response: Response };

function tooLarge(limit: number): Response {
  return Response.json(
    { error: `Request body is too large — the limit is ${Math.round(limit / 1024)} KB.` },
    { status: 413 }
  );
}

/**
 * Read a text body with a hard cap.
 *
 * The `Content-Length` header is checked first so an honest oversized client is
 * refused without reading anything; a chunked request (no length) is still
 * capped after it is buffered, which is the best a handler can do without
 * streaming — and far better than parsing it.
 */
export async function readTextBody(req: Request, limit = FORM_BODY_LIMIT): Promise<BodyRead<string>> {
  const declared = Number(req.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > limit) return { ok: false, response: tooLarge(limit) };
  let text: string;
  try {
    text = await req.text();
  } catch {
    return { ok: false, response: Response.json({ error: "The request body could not be read." }, { status: 400 }) };
  }
  if (text.length > limit) return { ok: false, response: tooLarge(limit) };
  return { ok: true, body: text };
}

/** Read and parse a JSON body through {@link readTextBody}. Values are unvalidated. */
export async function readJsonBody<T = unknown>(req: Request, limit = FORM_BODY_LIMIT): Promise<BodyRead<T>> {
  const read = await readTextBody(req, limit);
  if (!read.ok) return read;
  try {
    return { ok: true, body: JSON.parse(read.body) as T };
  } catch {
    return { ok: false, response: Response.json({ error: "Invalid JSON body." }, { status: 400 }) };
  }
}
