import { NextRequest } from "next/server";
import { isResponse, requireUserApi } from "@/lib/auth";
import { AiError } from "@/lib/ai-assistant";
import { runAiTask } from "@/lib/ai-tasks";
import { aiRateLimitResponse } from "@/lib/ai-rate-limit";
import { panelLicenseFeatureGate } from "@/lib/panel-license";

/**
 * One AI tool on a station page: explain an error, sum up listeners, draft show
 * notes, write station copy, or review song requests. Read-only.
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

  let body: { task?: unknown; stationId?: unknown; showId?: unknown; kind?: unknown };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  try {
    const text = await runAiTask(user, {
      task: String(body.task ?? ""),
      stationId: String(body.stationId ?? ""),
      showId: typeof body.showId === "string" ? body.showId : null,
      kind: typeof body.kind === "string" ? body.kind : null,
    });
    return Response.json({ ok: true, text });
  } catch (err) {
    if (err instanceof AiError) return Response.json({ error: err.message }, { status: err.status });
    console.error("[ai] task failed:", (err as Error).message);
    return Response.json({ error: "The AI could not answer. Try again." }, { status: 500 });
  }
}
