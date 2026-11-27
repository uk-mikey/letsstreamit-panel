import { NextRequest } from "next/server";
import { isResponse, requireUserApi } from "@/lib/auth";
import {
  busiestStations,
  networkHype,
  networkHypeTotals,
  purgeStationHype,
} from "@/lib/reactions";
import { HYPE_WINDOWS, clampDays, clampLimit, hypeWindow } from "@/lib/hype";
import { hypeBlockedStats } from "@/lib/hype-limit";

/**
 * Panel-wide listener hype (Admin → System overview).
 *
 *   GET    — the most-hyped tracks per station, the stations listeners engage
 *            with most, the totals for the window, and how many writes the
 *            per-listener rate limit refused.
 *   DELETE — clear a station's hype board (`?stationId=…`). Moderation only:
 *            it is the one way to undo a chart that was gamed.
 *
 * Admin-only, like every other route under /api/admin.
 */
export async function GET(req: NextRequest) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  if (user.role !== "admin") return Response.json({ error: "Forbidden" }, { status: 403 });

  const params = new URL(req.url).searchParams;
  const window = hypeWindow(params.get("window"));
  const days = clampDays(Number(params.get("days") ?? window.days));
  const limit = clampLimit(Number(params.get("limit") ?? 10));

  const [totals, top, stations, blocked] = await Promise.all([
    networkHypeTotals(days),
    networkHype(days, limit),
    busiestStations(days, 8),
    hypeBlockedStats(days),
  ]);

  return Response.json({ windowDays: days, windows: HYPE_WINDOWS, totals, top, stations, blocked });
}

export async function DELETE(req: NextRequest) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  if (user.role !== "admin") return Response.json({ error: "Forbidden" }, { status: 403 });

  const stationId = new URL(req.url).searchParams.get("stationId") || "";
  if (!stationId) return Response.json({ error: "stationId is required." }, { status: 400 });

  const removed = await purgeStationHype(stationId);
  return Response.json({ ok: true, removed });
}
