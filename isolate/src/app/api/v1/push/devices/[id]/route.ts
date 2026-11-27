import { NextRequest } from "next/server";
import { deletePushDevice, listPushDevices, pushCaller, pushDeviceView, updatePushDevice } from "@/lib/push";

/**
 * One registered device.
 *
 *   PATCH  — the listener's own settings: pause everything (`enabled: false`),
 *            subscribe to a set of events, or narrow the device to a handful of
 *            stations. A patch only touches what it names, so an app that
 *            re-sends one switch cannot wipe the others.
 *   DELETE — unregister. Called on sign-out and on "stop notifications"; the row
 *            is the only thing that makes a device reachable, so deleting it is
 *            what stops delivery, and no credential of the app's own is kept.
 *
 * The id is checked against the caller's own account, so a device id from another
 * account is a 404 rather than a way to switch somebody else's notifications off.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const caller = await pushCaller(req.headers, new URL(req.url));
  if (!caller) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const device = await updatePushDevice(caller.userId, id, {
    enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
    events: body.events,
    stations: body.stations,
    deviceName: body.deviceName,
    appVersion: body.appVersion,
    platform: body.platform,
    provider: body.provider,
  });
  if (!device) return Response.json({ error: "No such device on this account." }, { status: 404 });
  return Response.json({ ok: true, device: pushDeviceView(device) });
}

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const caller = await pushCaller(req.headers, new URL(req.url));
  if (!caller) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const removed = await deletePushDevice(caller.userId, id);
  if (!removed) return Response.json({ error: "No such device on this account." }, { status: 404 });
  // The count comes back so an app can tell "unregistered" from "unregistered and
  // this was the last device" without a second round trip.
  const devices = await listPushDevices(caller.userId);
  return Response.json({ ok: true, removed: id, count: devices.length });
}
