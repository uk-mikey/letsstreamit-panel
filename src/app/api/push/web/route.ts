import { NextRequest } from "next/server";
import { isResponse, requireUserApi } from "@/lib/auth";
import { getVapidKeys } from "@/lib/web-push";
import {
  listUserSubscriptions,
  removeSubscription,
  saveSubscription,
  setSubscriptionPreferences,
} from "@/lib/web-push-store";

export const dynamic = "force-dynamic";

/**
 * Browser push subscriptions for the installed panel app.
 *
 * Only the signed-in account's own browsers can be read, added or removed
 * here: a subscription is a capability to notify that browser, so it is never
 * listed for anyone else and never returned with its keys.
 *
 *   GET  → the VAPID public key the browser subscribes with, plus the
 *          account's current state (device count and preference switches)
 *   POST → { action: "subscribe" | "unsubscribe" | "preferences", ... }
 */

async function stateFor(userId: string) {
  const subs = await listUserSubscriptions(userId);
  // Preferences are shown from the newest subscription; the switches are
  // per-browser, and the card writes them to the browser it is running in.
  const latest = subs.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())[0];
  return {
    subscriptions: subs.length,
    wantsShift: latest ? latest.wantsShift : true,
    wantsAlerts: latest ? latest.wantsAlerts : true,
  };
}

export async function GET() {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  const keys = await getVapidKeys();
  return Response.json(
    { publicKey: keys.publicKey, ...(await stateFor(user.id)) },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(req: NextRequest) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;

  let body: Record<string, unknown>;
  try {
    const raw = await req.json();
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error();
    body = raw as Record<string, unknown>;
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  if (body.action === "subscribe") {
    const sub = (body.subscription ?? null) as
      | { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } }
      | null;
    if (!sub || typeof sub.endpoint !== "string" || !sub.keys || typeof sub.keys.p256dh !== "string" || typeof sub.keys.auth !== "string") {
      return Response.json({ error: "A push subscription with endpoint and keys is required." }, { status: 400 });
    }
    const saved = await saveSubscription({
      userId: user.id,
      endpoint: sub.endpoint,
      p256dh: sub.keys.p256dh,
      auth: sub.keys.auth,
      userAgent: req.headers.get("user-agent") ?? "",
      wantsShift: body.wantsShift !== false,
      wantsAlerts: body.wantsAlerts !== false,
    });
    if (!saved.ok) return Response.json({ error: saved.error }, { status: 400 });
    return Response.json({ ok: true, ...(await stateFor(user.id)) });
  }

  if (body.action === "unsubscribe") {
    if (typeof body.endpoint !== "string" || !body.endpoint) {
      return Response.json({ error: "An endpoint is required." }, { status: 400 });
    }
    await removeSubscription(user.id, body.endpoint);
    return Response.json({ ok: true, ...(await stateFor(user.id)) });
  }

  if (body.action === "preferences") {
    const wantsShift = typeof body.wantsShift === "boolean" ? body.wantsShift : undefined;
    const wantsAlerts = typeof body.wantsAlerts === "boolean" ? body.wantsAlerts : undefined;
    if (wantsShift === undefined && wantsAlerts === undefined) {
      return Response.json({ error: "Nothing to change." }, { status: 400 });
    }
    const endpoint = typeof body.endpoint === "string" && body.endpoint ? body.endpoint : undefined;
    const updated = await setSubscriptionPreferences(user.id, { wantsShift, wantsAlerts }, endpoint);
    if (updated === 0) return Response.json({ error: "No subscription to update. Enable alerts first." }, { status: 404 });
    return Response.json({ ok: true, ...(await stateFor(user.id)) });
  }

  return Response.json({ error: "Unknown action." }, { status: 400 });
}
