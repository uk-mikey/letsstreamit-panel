import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { getCurrentUser, isResponse, requireUserApi } from "@/lib/auth";
import { db } from "@/lib/db";
import { membershipTiers, stations } from "@/lib/schema";
import {
  activeMembership,
  billingPortalUrl,
  createMembershipCheckout,
  stationMembers,
  stationTiers,
  stripeConfigured,
} from "@/lib/memberships";

/**
 * Listener memberships (feature 1).
 *
 * GET  — public: the station's tiers, whether the viewer is a member, and (for
 *        the owner) the subscriber list.
 * POST — { action: "join", tierId }       → Stripe Checkout URL (signed in)
 *        { action: "portal" }             → Stripe Billing Portal URL
 *        { action: "create-tier", name, priceCents, interval, perks }
 *        { action: "delete-tier", tierId }  (owner only)
 */
async function stationOr404(id: string) {
  const rows = await db().select().from(stations).where(eq(stations.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const st = await stationOr404(id);
  if (!st) return Response.json({ error: "Station not found." }, { status: 404 });

  const tiers = await stationTiers(st.id);
  const viewer = await getCurrentUser();
  const isOwner = !!viewer && (viewer.role === "admin" || viewer.id === st.userId);
  const mine = viewer ? await activeMembership(viewer.id, st.id) : null;

  return Response.json({
    configured: stripeConfigured(),
    tiers,
    signedIn: !!viewer,
    member: mine ? { status: mine.status, tierId: mine.tierId, renewsAt: mine.currentPeriodEnd } : null,
    ...(isOwner ? { members: await stationMembers(st.id) } : {}),
  });
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const st = await stationOr404(id);
  if (!st) return Response.json({ error: "Station not found." }, { status: 404 });

  let body: {
    action?: string;
    tierId?: string;
    name?: string;
    priceCents?: number;
    interval?: string;
    perks?: string;
  };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  if (body.action === "join") {
    const user = await requireUserApi();
    if (isResponse(user)) return user;
    const tierId = String(body.tierId || "");
    if (!tierId) return Response.json({ error: "Choose a membership tier." }, { status: 400 });
    const result = await createMembershipCheckout(tierId, user.id);
    if ("error" in result) return Response.json({ error: result.error }, { status: 400 });
    return Response.json({ url: result.url });
  }

  if (body.action === "portal") {
    const user = await requireUserApi();
    if (isResponse(user)) return user;
    const result = await billingPortalUrl(user.id);
    if ("error" in result) return Response.json({ error: result.error }, { status: 400 });
    return Response.json({ url: result.url });
  }

  // Everything below is owner-only tier management.
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  if (user.role !== "admin" && user.id !== st.userId) {
    return Response.json({ error: "Only the station owner can do that." }, { status: 403 });
  }

  if (body.action === "create-tier") {
    const name = String(body.name || "").trim().slice(0, 60);
    const priceCents = Math.floor(Number(body.priceCents) || 0);
    if (!name) return Response.json({ error: "Tier name is required." }, { status: 400 });
    if (priceCents < 100 || priceCents > 100_000) {
      return Response.json({ error: "Price must be between $1 and $1000." }, { status: 400 });
    }
    const [tier] = await db()
      .insert(membershipTiers)
      .values({
        stationId: st.id,
        name,
        priceCents,
        interval: body.interval === "year" ? "year" : "month",
        perks: String(body.perks || "").trim().slice(0, 300),
      })
      .returning();
    return Response.json({ tier }, { status: 201 });
  }

  if (body.action === "delete-tier") {
    const tierId = String(body.tierId || "");
    if (!tierId) return Response.json({ error: "Missing tierId." }, { status: 400 });
    await db()
      .delete(membershipTiers)
      .where(and(eq(membershipTiers.id, tierId), eq(membershipTiers.stationId, st.id)));
    return Response.json({ ok: true });
  }

  if (body.action === "toggle-tier") {
    const tierId = String(body.tierId || "");
    const active = body.perks === "on";
    if (!tierId) return Response.json({ error: "Missing tierId." }, { status: 400 });
    await db()
      .update(membershipTiers)
      .set({ active })
      .where(and(eq(membershipTiers.id, tierId), eq(membershipTiers.stationId, st.id)));
    return Response.json({ ok: true });
  }

  return Response.json({ error: "Unknown action." }, { status: 400 });
}
