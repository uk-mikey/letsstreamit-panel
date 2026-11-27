import { NextRequest } from "next/server";
import {
  pushCaller,
  pushStationAccess,
  pushStationScopeIds,
  reachableDeviceCount,
  recentPushNotifications,
  sendPush,
} from "@/lib/push";
import { PUSH_AUDIENCES, PUSH_EVENTS, parsePushAudience } from "@/lib/push-shared";

/**
 * Sending a push, and reading what was sent.
 *
 *   POST — send one notification. Needs the `push` scope when a key is used, and
 *          access to the station it names: this is the call a station's own
 *          backend makes when something happened, and the one the panel's
 *          "send me a test push" uses (`audience: "test"`).
 *   GET  — the newest sends for the account's stations, with the target counts.
 *          This is the answer to "the app says it got nothing" — a send that
 *          targeted nobody, or went out as `transport: "log"` because no
 *          Apple/Google credential is saved, is visible here rather than guessed
 *          at, down to which device accepted it and which refused.
 *
 * Refusals name the missing scope or the missing station, because the two most
 * common mistakes here are a read-only key and a station id from another install.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const caller = await pushCaller(req.headers, url);
  if (!caller) return Response.json({ error: "Unauthorized" }, { status: 401 });
  if (!caller.canSend) {
    return Response.json(
      { error: "This key may not read push history — it needs the “push” scope." },
      { status: 403 }
    );
  }

  const stationId = (url.searchParams.get("stationId") || "").trim();

  // One station: its own list, plus how many devices are reachable for a typical
  // event — the number an operator wants before deciding whether a push is worth
  // sending at all.
  if (stationId) {
    const access = await pushStationAccess(caller, stationId);
    if (!access.ok) return Response.json({ error: access.error }, { status: access.status });
    const [sends, reachable] = await Promise.all([
      recentPushNotifications({ stationId, limit: 25 }),
      reachableDeviceCount(stationId, PUSH_EVENTS[0]!.id),
    ]);
    return Response.json({ stationId, sends, count: sends.length, reachable });
  }

  // No filter: an admin sees the panel, everyone else sees their own stations.
  // A station-scoped key is already narrowed to its one station; an account with
  // no stations gets an empty list rather than everybody else's sends.
  const sends = caller.isAdmin
    ? await recentPushNotifications({ limit: 25 })
    : await recentPushNotifications({
        stationIds: await pushStationScopeIds(caller),
        limit: 25,
      });
  return Response.json({ sends, count: sends.length });
}

export async function POST(req: NextRequest) {
  const url = new URL(req.url);
  const caller = await pushCaller(req.headers, url);
  if (!caller) {
    return Response.json(
      { error: "An API key with the “push” scope, or a signed-in account, is required." },
      { status: 401 }
    );
  }
  if (!caller.canSend) {
    return Response.json(
      { error: "This key may not send push notifications — it needs the “push” scope." },
      { status: 403 }
    );
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const audience = parsePushAudience(body.audience);
  const stationId = String(body.stationId ?? "").trim();

  // A test goes to the sender's own devices, which needs no station; anything
  // addressed to listeners has to name the station it is about, or it would be a
  // claim about a station nobody can point at.
  if (audience !== "test" && !stationId) {
    return Response.json(
      { error: "Name the station this push is about (stationId), or use audience “test” for your own devices." },
      { status: 400 }
    );
  }

  if (stationId) {
    const access = await pushStationAccess(caller, stationId);
    if (!access.ok) return Response.json({ error: access.error }, { status: access.status });
  }

  const result = await sendPush({
    stationId: stationId || null,
    userId: caller.userId,
    sentBy: caller.userId,
    audience,
    event: body.event,
    title: body.title,
    body: body.body,
    data: body.data,
    recordWhenEmpty: true,
  });
  if ("error" in result) return Response.json({ error: result.error }, { status: 400 });

  return Response.json(
    {
      ...result,
      audiences: PUSH_AUDIENCES,
      hint:
        result.delivered > 0
          ? `${result.delivered} of ${result.targeted} devices accepted it (via ${result.transport}).`
          : result.detail,
    },
    { status: 201 }
  );
}
