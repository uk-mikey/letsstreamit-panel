import { PUSH_ALL, PUSH_AUDIENCES, PUSH_EVENTS, PUSH_PATH, PUSH_PLATFORMS } from "@/lib/push-shared";

/**
 * `GET /api/v1/push/events` — what a device can subscribe to.
 *
 * Open on purpose. This is the vocabulary an app renders as its notification
 * settings screen, and an app that has not signed anybody in yet still has to
 * know which switches to draw. It contains no listener data and no panel state —
 * just the event ids, their labels and which of them only an operator sends.
 *
 * The response also carries the platform ids accepted by registration and the
 * wildcard both subscription columns use, so an app never has to hard-code a
 * string this panel might not accept.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json({
    path: PUSH_PATH,
    /** Subscribe to this and receive everything, including events added later. */
    all: PUSH_ALL,
    events: PUSH_EVENTS,
    platforms: PUSH_PLATFORMS,
    audiences: PUSH_AUDIENCES,
  });
}
