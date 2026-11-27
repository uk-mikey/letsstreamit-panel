import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { isResponse } from "@/lib/auth";
import { requireStationApi } from "@/lib/stations";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { startAutodj, stationStatus, stopAutodj } from "@/lib/streams";
import { stationLockedForProvisioning } from "@/lib/provisioning";

const ACTIONS = ["start", "stop", "restart"] as const;
type Action = (typeof ACTIONS)[number];

/**
 * AutoDJ control endpoint.
 *
 * POST body:
 *   { action: "start" | "stop" | "restart" }  — explicit control (preferred)
 *   { enabled: boolean }                      — legacy toggle, mapped to start/stop
 *
 * The `autodj_enabled` column is always kept in sync with the requested state
 * so the 60s reconcile loop never fights the operator (a stopped AutoDJ is
 * recorded as disabled, a restarted one stays enabled).
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id);
  if (isResponse(access)) return access;

  let body: { enabled?: boolean; action?: unknown };
  try {
    body = await req.json();
  } catch {
    body = {};
  }

  if (body.action !== undefined && !(typeof body.action === "string" && (ACTIONS as readonly string[]).includes(body.action))) {
    return Response.json(
      { error: "Unknown AutoDJ action — use start, stop or restart." },
      { status: 400 }
    );
  }
  const action: Action =
    typeof body.action === "string" && (ACTIONS as readonly string[]).includes(body.action)
      ? (body.action as Action)
      : body.enabled === false
        ? "stop"
        : "start";

  const st = access.st;
  const enable = action !== "stop";
  await db().update(stations).set({ autodjEnabled: enable }).where(eq(stations.id, st.id));
  const updated = { ...st, autodjEnabled: enable };

  if (action === "stop") {
    await stopAutodj(st.id);
    return Response.json({ ok: true, autodjEnabled: false, message: "AutoDJ stopped." });
  }

  // A suspended service must not be able to restart its AutoDJ either — the
  // engine being down when it was suspended is not a promise it stays down.
  // Stopping is always allowed, so a suspension can wind the station down.
  if (access.role !== "admin" && (await stationLockedForProvisioning(st.id))) {
    return Response.json(
      { error: "This station is suspended — AutoDJ stays off until the invoice is settled." },
      { status: 403 }
    );
  }

  // start / restart: the stream engine must be up first
  const status = await stationStatus(updated);
  if (!status.engineRunning) {
    return Response.json(
      { error: "Start the stream before starting AutoDJ." },
      { status: 400 }
    );
  }

  if (action === "start" && status.autodjRunning) {
    return Response.json({
      ok: true,
      autodjEnabled: true,
      alreadyRunning: true,
      message: "AutoDJ is already running.",
    });
  }

  if (action === "restart") await stopAutodj(st.id);
  const res = await startAutodj(updated);
  if (!res.ok) return Response.json({ error: res.error }, { status: 500 });

  return Response.json({
    ok: true,
    autodjEnabled: true,
    message: action === "restart" ? "AutoDJ restarted." : "AutoDJ started.",
  });
}
