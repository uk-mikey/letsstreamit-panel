import { NextRequest } from "next/server";
import { isResponse } from "@/lib/auth";
import { requireStationApi } from "@/lib/stations";
import { deliveryStats, deliveryViews, listWebhooks, recentDeliveries, testWebhook, webhookViews } from "@/lib/webhooks";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Send one test event through a webhook, whatever its event selection says.
 * The result (status, latency, answer) comes straight back so the owner can fix
 * a URL without waiting for a real track change, and the attempt lands in the
 * delivery log like any other.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id, { owner: true });
  if (isResponse(access)) return access;

  let body: { webhookId?: unknown };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  if (typeof body.webhookId !== "string" || !UUID_RE.test(body.webhookId))
    return Response.json({ error: "Invalid webhook id." }, { status: 400 });

  const result = await testWebhook(access.st.id, body.webhookId, access.st);
  if (!result.ok) return Response.json({ error: result.error }, { status: 404 });

  const hooks = await listWebhooks(access.st.id);
  const [stats, deliveries] = await Promise.all([
    deliveryStats(hooks.map((h) => h.id)),
    recentDeliveries(access.st.id, 20),
  ]);

  return Response.json({
    delivery: result.result,
    hooks: webhookViews(hooks, stats),
    deliveries: deliveryViews(deliveries),
  });
}
