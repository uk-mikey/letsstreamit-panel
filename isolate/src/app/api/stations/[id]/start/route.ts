import { NextRequest } from "next/server";
import { isResponse } from "@/lib/auth";
import { requireStationApi } from "@/lib/stations";
import { sendStationNotice } from "@/lib/mailer";
import { startAutodj, startEngine } from "@/lib/streams";
import { capture } from "@/lib/analytics";
import { stationLockedForProvisioning } from "@/lib/provisioning";
import { pushStationLive } from "@/lib/push";

export async function POST(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  // Owners, admins and the station's DJ crew may start the stream.
  const access = await requireStationApi(id);
  if (isResponse(access)) return access;
  const { user, st, role } = access;

  // A service suspended by the billing platform (WHMCS/Blesta/… unpaid invoice)
  // must stay off air even though the customer owns the Start button. Admins
  // are exempt so support can put a station back up to look at it.
  if (role !== "admin" && (await stationLockedForProvisioning(st.id))) {
    return Response.json(
      {
        error:
          "This station is suspended. Settle the invoice in your billing area and it will be unlocked.",
      },
      { status: 403 }
    );
  }

  const res = await startEngine(st);
  if (!res.ok) return Response.json({ error: res.error }, { status: 500 });

  if (st.autodjEnabled) {
    const dj = await startAutodj({ ...st, status: "running" });
    if (!dj.ok) {
      return Response.json({
        ok: true,
        warning: `Stream is live but AutoDJ failed to start: ${dj.error}`,
      });
    }
  }

  try {
    await sendStationNotice(user.email, st.name, "started streaming", user.name);
  } catch {
    /* best effort */
  }
  // Push (the listener app's "station went live"): after the engine is actually
  // up, and never allowed to fail the start — a station on air with a missed
  // notification is a better outcome than a 500 in front of a DJ.
  try {
    await pushStationLive(st);
  } catch {
    /* the push log records whatever happened */
  }
  // Plugin stream event — after the engine is actually up.
  try {
    const { streamStarted } = await import("@/lib/plugins/registry");
    await streamStarted(st.id, st.name);
  } catch {
    /* plugins are optional */
  }
  void capture("station_started", user.id, { stationId: st.id, engine: st.engine, kind: st.kind });
  return Response.json({ ok: true });
}
