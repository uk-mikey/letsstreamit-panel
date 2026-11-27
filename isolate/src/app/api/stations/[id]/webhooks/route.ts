import { NextRequest } from "next/server";
import { isResponse } from "@/lib/auth";
import { requireStationApi } from "@/lib/stations";
import {
  createWebhook,
  deleteWebhook,
  deliveryStats,
  deliveryViews,
  listWebhooks,
  recentDeliveries,
  updateWebhook,
  webhookViews,
} from "@/lib/webhooks";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Webhooks ship events and can reach internal hosts, so owners/admins only. */
async function ownerContext(id: string) {
  return requireStationApi(id, { owner: true });
}

async function payload(stationId: string) {
  const hooks = await listWebhooks(stationId);
  const [stats, deliveries] = await Promise.all([
    deliveryStats(hooks.map((h) => h.id)),
    recentDeliveries(stationId, 20),
  ]);
  return { hooks: webhookViews(hooks, stats), deliveries: deliveryViews(deliveries) };
}

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await ownerContext(id);
  if (isResponse(access)) return access;
  return Response.json(await payload(access.st.id));
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await ownerContext(id);
  if (isResponse(access)) return access;

  let body: { url?: unknown; events?: unknown; secret?: unknown };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const result = await createWebhook({
    stationId: access.st.id,
    url: body.url,
    events: body.events,
    secret: body.secret,
  });
  if (!result.ok) return Response.json({ error: result.error }, { status: 400 });
  return Response.json(await payload(access.st.id), { status: 201 });
}

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await ownerContext(id);
  if (isResponse(access)) return access;

  let body: {
    webhookId?: unknown;
    url?: unknown;
    events?: unknown;
    secret?: unknown;
    enabled?: unknown;
  };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  if (typeof body.webhookId !== "string" || !UUID_RE.test(body.webhookId))
    return Response.json({ error: "Invalid webhook id." }, { status: 400 });

  const result = await updateWebhook(access.st.id, body.webhookId, {
    url: body.url,
    events: body.events,
    secret: body.secret,
    enabled: body.enabled,
  });
  if (!result.ok) return Response.json({ error: result.error }, { status: 400 });
  return Response.json(await payload(access.st.id));
}

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await ownerContext(id);
  if (isResponse(access)) return access;

  const webhookId = new URL(req.url).searchParams.get("webhookId") ?? "";
  if (!UUID_RE.test(webhookId))
    return Response.json({ error: "Invalid webhook id." }, { status: 400 });

  const removed = await deleteWebhook(access.st.id, webhookId);
  if (!removed)
    return Response.json({ error: "That webhook is already gone." }, { status: 404 });
  return Response.json(await payload(access.st.id));
}
