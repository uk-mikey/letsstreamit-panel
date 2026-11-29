import { srsPublishAllowed, type SrsPublishHook } from "@/lib/video";

/**
 * SRS on_publish hook.
 *
 * SRS is configured with a static config, so this is where per-station stream
 * keys are enforced: every publish asks this panel whether the requested SRS
 * stream belongs to a current video station whose engine is SRS. The URL carries
 * a loopback-only shared secret generated with the SRS config; without it the
 * route refuses before touching the database.
 *
 * SRS expects HTTP 200 and the body `0` to allow a publish. Anything else —
 * a missing/invalid token, an unknown stream, or a database failure — rejects
 * the broadcast rather than letting an unauthenticated publisher on air.
 */
export async function POST(req: Request) {
  const token = new URL(req.url).searchParams.get("token") ?? "";
  try {
    const raw = await req.text();
    if (!raw || raw.length > 16_384) return new Response("denied", { status: 403 });
    const body = JSON.parse(raw) as SrsPublishHook;
    const allowed = await srsPublishAllowed(token, body);
    return allowed ? new Response("0") : new Response("denied", { status: 403 });
  } catch {
    // Bad JSON and a failed lookup are both a refusal. The detail belongs in
    // the panel log, not in SRS's hook response.
    return new Response("denied", { status: 403 });
  }
}
