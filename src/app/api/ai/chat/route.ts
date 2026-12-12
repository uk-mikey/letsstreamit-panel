import { NextRequest } from "next/server";
import { isResponse, requireUserApi } from "@/lib/auth";
import { AiError, chatWithAi } from "@/lib/ai-assistant";
import { aiRateLimitResponse } from "@/lib/ai-rate-limit";
import { panelLicenseFeatureGate } from "@/lib/panel-license";

/**
 * One question to the account's own AI provider.
 *
 * The key stays on the server: the browser sends the conversation and, at most,
 * the station it is asking about. The reply is returned once and the panel keeps
 * no copy — there is no conversation table, on purpose.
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

  let body: { messages?: unknown; stationId?: string | null };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  try {
    const answer = await chatWithAi({
      user,
      messages: body.messages,
      stationId: body.stationId || null,
    });
    return Response.json({ ok: true, ...answer });
  } catch (err) {
    if (err instanceof AiError) return Response.json({ error: err.message }, { status: err.status });
    console.error("[ai] chat failed:", (err as Error).message);
    return Response.json({ error: "The assistant could not answer. Try again." }, { status: 500 });
  }
}
