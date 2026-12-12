import { red5PublishAllowed, type Red5AuthHook } from "@/lib/video";
import { panelLicenseFeatureGate } from "@/lib/panel-license";

/**
 * Red5 Pro round-trip authentication hook.
 *
 * Red5's simple-auth plugin sends every publish here before allowing it on air.
 * The URL carries a loopback-only secret generated with the Red5 config, and the
 * body names the stream being published. The panel answers with Red5's expected
 * `{ "result": boolean }` shape; unknown keys and database failures are denied.
 *
 * OBS sends a shared username/password on the Server URL because Red5 requires
 * those connection arguments before it calls this endpoint. They are not
 * per-station credentials; the current stream key in `streamID` is what decides
 * whether the publisher may go live.
 */
export async function POST(req: Request) {
  const token = new URL(req.url).searchParams.get("token") ?? "";
  try {
    // Red5 Pro is a Pro feature. A Free plan or a lapsed licence refuses each
    // new publish; a stream already on air keeps running until its publisher
    // reconnects.
    const licenceBlocked = await panelLicenseFeatureGate("red5");
    if (licenceBlocked) return Response.json({ result: false }, { status: 403 });
    const raw = await req.text();
    if (!raw || raw.length > 16_384) return Response.json({ result: false }, { status: 403 });
    const body = JSON.parse(raw) as Red5AuthHook;
    const allowed = await red5PublishAllowed(token, body);
    return Response.json({ result: allowed });
  } catch {
    // Bad JSON and a failed lookup are both a refusal. The detail belongs in the
    // panel log, not in Red5's hook response.
    return Response.json({ result: false }, { status: 403 });
  }
}
