import { NextRequest } from "next/server";
import {
  listPushDevices,
  pushCaller,
  pushDeviceView,
  pushTransport,
  pushTransportNote,
  registerPushDevice,
} from "@/lib/push";
import { PUSH_EVENTS, PUSH_PATH } from "@/lib/push-shared";

/**
 * The listener app's own devices.
 *
 *   GET  — the devices this account has registered, with their preferences. The
 *          token is masked: it is never returned in full once it has been sent,
 *          because a token in a screenshot is a way to push to somebody's phone
 *          as this station's app.
 *   POST — register (or refresh) one install. Idempotent per token, so an app
 *          that registers on every launch updates its row rather than filling
 *          the table.
 *
 * Authentication is either the signed-in account (a listener app with the app's
 * own login) or any API key: a key acts as its owner, so an owner's script can
 * register the owner's own devices or a listener app can be driven from a server
 * that holds a key. Neither can register a device *for* somebody else — the
 * account id is the caller's, never the body's.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const caller = await pushCaller(req.headers, new URL(req.url));
  if (!caller) {
    return Response.json(
      { error: "Sign in, or send an API key: Authorization: Bearer lsi_…" },
      { status: 401 }
    );
  }
  const devices = await listPushDevices(caller.userId);
  return Response.json({
    count: devices.length,
    devices: devices.map(pushDeviceView),
    events: PUSH_EVENTS,
    path: PUSH_PATH,
    transport: pushTransport(),
    transportNote: pushTransportNote(),
  });
}

export async function POST(req: NextRequest) {
  const caller = await pushCaller(req.headers, new URL(req.url));
  if (!caller) {
    return Response.json(
      { error: "Sign in, or send an API key: Authorization: Bearer lsi_…" },
      { status: 401 }
    );
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const result = await registerPushDevice({
    userId: caller.userId,
    token: body.token,
    platform: body.platform,
    app: body.app,
    deviceName: body.deviceName ?? body.device,
    appVersion: body.appVersion,
    events: body.events,
    stations: body.stations,
    provider: body.provider,
  });
  if ("error" in result) {
    return Response.json(
      { error: result.error, code: result.code },
      { status: result.code === "limit" ? 409 : 400 }
    );
  }

  return Response.json(
    {
      ok: true,
      created: result.created,
      device: pushDeviceView(result.device),
      events: PUSH_EVENTS,
      transport: pushTransport(),
      transportNote: pushTransportNote(),
    },
    { status: result.created ? 201 : 200 }
  );
}
