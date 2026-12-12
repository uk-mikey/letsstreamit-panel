import { NextRequest } from "next/server";
import { isResponse, requireUserApi } from "@/lib/auth";
import { AiError, openChatStream } from "@/lib/ai-assistant";
import { aiRateLimitResponse } from "@/lib/ai-rate-limit";
import { panelLicenseFeatureGate } from "@/lib/panel-license";

/**
 * Streamed answer for the AI chat.
 *
 * Events: meta (provider and model), delta (text), done (full reply) and error.
 * The stream has no look-ups or action proposals — the page says so on the
 * switch. A failure before the stream opens is a normal JSON error, so a bad
 * key reads exactly as it does in the non-streaming chat.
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
    const opened = await openChatStream({
      user,
      messages: body.messages,
      stationId: body.stationId || null,
    });
    return new Response(opened.body, {
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
        "x-accel-buffering": "no",
      },
    });
  } catch (err) {
    if (err instanceof AiError) return Response.json({ error: err.message }, { status: err.status });
    console.error("[ai] stream failed:", (err as Error).message);
    return Response.json({ error: "The assistant could not answer. Try again." }, { status: 500 });
  }
}
