import { NextRequest } from "next/server";
import { deletePushDeviceByToken, pushCaller } from "@/lib/push";
import { validatePushToken } from "@/lib/push-shared";

/**
 * `POST /api/v1/push/devices/unregister` — stop pushing to this token.
 *
 * The counterpart to registration for the one moment an app cannot use the id the
 * panel gave it: signing out. The push library hands the app its own token on
 * every launch, but the device id only exists in the response to a registration
 * the app may have made on a previous install, so "sign out" would otherwise
 * leave a device receiving a signed-out listener's notifications.
 *
 * Idempotent: a token this account does not have is a 200 with `removed: false`.
 * The app is signing out — it does not need an error to handle, and a retry after
 * a dropped response must not fail.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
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

  const token = validatePushToken(body.token);
  if (!token.ok) return Response.json({ error: token.error }, { status: 400 });

  const removed = await deletePushDeviceByToken(caller.userId, token.value);
  return Response.json({ ok: true, removed });
}
