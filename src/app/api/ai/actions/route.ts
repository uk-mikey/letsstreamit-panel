import { NextRequest } from "next/server";
import { isResponse, requireUserApi } from "@/lib/auth";
import { executeAiAction } from "@/lib/ai-actions";
import { aiRateLimitResponse } from "@/lib/ai-rate-limit";
import { panelLicenseFeatureGate } from "@/lib/panel-license";

/**
 * Confirm one AutoDJ action that the assistant proposed.
 *
 * The model cannot call this route. A person sees the proposal in the chat and
 * clicks Confirm; this route re-checks station access, runs the same engine
 * calls as the Broadcast controls, and writes an audit row. A session that could
 * already use those controls gains nothing here.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;

  const licenceBlocked = await panelLicenseFeatureGate("ai");
  if (licenceBlocked) return licenceBlocked;

  const limited = aiRateLimitResponse(user.id);
  if (limited) return limited;

  let body: { stationId?: unknown; action?: unknown };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const result = await executeAiAction(user, {
    stationId: String(body.stationId ?? ""),
    action: String(body.action ?? ""),
  });
  if (!result.ok) return Response.json({ error: result.error }, { status: result.status });
  return Response.json({ ok: true, message: result.message });
}
