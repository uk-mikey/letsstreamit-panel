import { red5InvalidateAllowed } from "@/lib/video";

/**
 * Red5 Pro's invalidation callback, called when a publisher disconnects.
 *
 * It does not decide whether a stream may publish, so it only verifies the
 * loopback secret and acknowledges. Keeping it separate from the validation
 * endpoint means an unpublish is never denied just because the station key was
 * rotated while its old publisher was still connected.
 */
export async function POST(req: Request) {
  const token = new URL(req.url).searchParams.get("token") ?? "";
  if (!red5InvalidateAllowed(token)) {
    return Response.json({ result: false }, { status: 403 });
  }
  return Response.json({ result: true });
}
