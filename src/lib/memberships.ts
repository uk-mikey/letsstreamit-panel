import { and, desc, eq, gt, inArray, isNull, or } from "drizzle-orm";
import { db } from "./db";
import { integrationValue } from "./integration-env";
import { membershipTiers, memberships, stations, users } from "./schema";

/**
 * Listener memberships (feature 1) — recurring paid tiers on top of the
 * existing subscriber-only stream gate. Stripe over plain fetch, same shape as
 * tips.ts, so the panel needs no SDK: without STRIPE_SECRET_KEY the whole
 * feature reports "not configured" instead of failing.
 *
 * Credentials: STRIPE_SECRET_KEY via Admin → Integrations (a server environment
 * variable of the same name wins), NEXT_PUBLIC_BASE_URL from the environment.
 */

const API = "https://api.stripe.com/v1";

export function stripeConfigured(): boolean {
  return integrationValue("STRIPE_SECRET_KEY") !== "";
}

function auth(): Record<string, string> {
  return {
    Authorization: `Bearer ${integrationValue("STRIPE_SECRET_KEY")}`,
    "Content-Type": "application/x-www-form-urlencoded",
  };
}

export type Tier = typeof membershipTiers.$inferSelect;

export async function stationTiers(stationId: string): Promise<Tier[]> {
  return await db()
    .select()
    .from(membershipTiers)
    .where(eq(membershipTiers.stationId, stationId))
    .orderBy(membershipTiers.priceCents);
}

export async function stationHasTiers(stationId: string): Promise<boolean> {
  const rows = await db()
    .select({ id: membershipTiers.id })
    .from(membershipTiers)
    .where(and(eq(membershipTiers.stationId, stationId), eq(membershipTiers.active, true)))
    .limit(1);
  return rows.length > 0;
}

/** An active (or still-in-period past-due) membership for a listener. */
export async function activeMembership(userId: string, stationId: string) {
  const rows = await db()
    .select()
    .from(memberships)
    .where(
      and(
        eq(memberships.userId, userId),
        eq(memberships.stationId, stationId),
        inArray(memberships.status, ["active", "past_due"]),
        or(isNull(memberships.currentPeriodEnd), gt(memberships.currentPeriodEnd, new Date()))
      )
    )
    .limit(1);
  return rows[0] ?? null;
}

export async function stationMembers(stationId: string, limit = 100) {
  return await db()
    .select({
      id: memberships.id,
      status: memberships.status,
      createdAt: memberships.createdAt,
      currentPeriodEnd: memberships.currentPeriodEnd,
      email: users.email,
      name: users.name,
      tierName: membershipTiers.name,
      priceCents: membershipTiers.priceCents,
    })
    .from(memberships)
    .innerJoin(users, eq(memberships.userId, users.id))
    .leftJoin(membershipTiers, eq(memberships.tierId, membershipTiers.id))
    .where(eq(memberships.stationId, stationId))
    .orderBy(desc(memberships.createdAt))
    .limit(limit);
}

/**
 * Resolve (creating once) the Stripe price backing a tier. Prices are created
 * on first checkout so operators only ever type a name and an amount.
 */
async function priceFor(tier: Tier, stationName: string): Promise<{ id: string } | { error: string }> {
  if (tier.stripePriceId) return { id: tier.stripePriceId };

  const product = new URLSearchParams({ name: `${stationName} — ${tier.name}` });
  const pRes = await fetch(`${API}/products`, { method: "POST", headers: auth(), body: product });
  const productData = (await pRes.json()) as { id?: string; error?: { message?: string } };
  if (!pRes.ok || !productData.id) return { error: productData.error?.message || "Stripe product failed." };

  const price = new URLSearchParams({
    product: productData.id,
    currency: "usd",
    unit_amount: String(tier.priceCents),
    "recurring[interval]": tier.interval === "year" ? "year" : "month",
  });
  const prRes = await fetch(`${API}/prices`, { method: "POST", headers: auth(), body: price });
  const priceData = (await prRes.json()) as { id?: string; error?: { message?: string } };
  if (!prRes.ok || !priceData.id) return { error: priceData.error?.message || "Stripe price failed." };

  await db()
    .update(membershipTiers)
    .set({ stripePriceId: priceData.id })
    .where(eq(membershipTiers.id, tier.id));
  return { id: priceData.id };
}

/** Start a subscription checkout for a listener. */
export async function createMembershipCheckout(
  tierId: string,
  userId: string
): Promise<{ url: string } | { error: string }> {
  if (!stripeConfigured()) return { error: "Memberships are not configured on this server yet." };

  const tiers = await db().select().from(membershipTiers).where(eq(membershipTiers.id, tierId)).limit(1);
  const tier = tiers[0];
  if (!tier || !tier.active) return { error: "That membership tier is not available." };

  const stRows = await db().select().from(stations).where(eq(stations.id, tier.stationId)).limit(1);
  const st = stRows[0];
  if (!st) return { error: "Station not found." };

  const userRows = await db().select().from(users).where(eq(users.id, userId)).limit(1);
  const user = userRows[0];
  if (!user) return { error: "Account not found." };

  const price = await priceFor(tier, st.name);
  if ("error" in price) return { error: price.error };

  const base = process.env.NEXT_PUBLIC_BASE_URL || "";
  const params = new URLSearchParams({
    mode: "subscription",
    customer_email: user.email,
    "line_items[0][price]": price.id,
    "line_items[0][quantity]": "1",
    success_url: `${base}/s/${st.slug || st.id}/now-playing?member=welcome`,
    cancel_url: `${base}/s/${st.slug || st.id}/now-playing`,
    "metadata[kind]": "membership",
    "metadata[userId]": user.id,
    "metadata[stationId]": st.id,
    "metadata[tierId]": tier.id,
    "subscription_data[metadata][kind]": "membership",
    "subscription_data[metadata][userId]": user.id,
    "subscription_data[metadata][stationId]": st.id,
    "subscription_data[metadata][tierId]": tier.id,
  });

  try {
    const res = await fetch(`${API}/checkout/sessions`, {
      method: "POST",
      headers: auth(),
      body: params,
      signal: AbortSignal.timeout(15_000),
    });
    const data = (await res.json()) as { url?: string; error?: { message?: string } };
    if (!res.ok || !data.url) return { error: data.error?.message || "Could not start checkout." };
    return { url: data.url };
  } catch (err) {
    return { error: (err as Error).message };
  }
}

/** Stripe Billing Portal so listeners can change or cancel their own plan. */
export async function billingPortalUrl(userId: string): Promise<{ url: string } | { error: string }> {
  if (!stripeConfigured()) return { error: "Memberships are not configured on this server yet." };
  const rows = await db()
    .select({ customer: memberships.stripeCustomerId })
    .from(memberships)
    .where(eq(memberships.userId, userId))
    .orderBy(desc(memberships.createdAt))
    .limit(1);
  const customer = rows[0]?.customer;
  if (!customer) return { error: "No membership found for this account." };

  const params = new URLSearchParams({
    customer,
    return_url: `${process.env.NEXT_PUBLIC_BASE_URL || ""}/dashboard/settings`,
  });
  try {
    const res = await fetch(`${API}/billing_portal/sessions`, {
      method: "POST",
      headers: auth(),
      body: params,
      signal: AbortSignal.timeout(15_000),
    });
    const data = (await res.json()) as { url?: string; error?: { message?: string } };
    if (!res.ok || !data.url) return { error: data.error?.message || "Could not open the billing portal." };
    return { url: data.url };
  } catch (err) {
    return { error: (err as Error).message };
  }
}

type StripeSubscription = {
  id?: string;
  status?: string;
  customer?: string;
  current_period_end?: number;
  metadata?: Record<string, string>;
};

/** Record a completed subscription checkout (called from the Stripe webhook). */
export async function applyMembershipCheckout(session: {
  customer?: string;
  subscription?: string;
  metadata?: Record<string, string>;
}): Promise<void> {
  const md = session.metadata || {};
  if (md.kind !== "membership" || !md.userId || !md.stationId) return;
  const existing = await db()
    .select()
    .from(memberships)
    .where(
      and(eq(memberships.userId, md.userId), eq(memberships.stationId, md.stationId))
    )
    .limit(1);
  const values = {
    userId: md.userId,
    stationId: md.stationId,
    tierId: md.tierId || null,
    status: "active",
    stripeCustomerId: session.customer ?? null,
    stripeSubscriptionId: session.subscription ?? null,
  };
  if (existing[0]) {
    await db().update(memberships).set(values).where(eq(memberships.id, existing[0].id));
  } else {
    await db().insert(memberships).values(values);
  }
}

/** Keep status/period in sync from customer.subscription.* webhooks. */
export async function applySubscriptionUpdate(sub: StripeSubscription): Promise<void> {
  if (!sub.id) return;
  const status = sub.status === "active" || sub.status === "trialing" ? "active" : sub.status === "past_due" ? "past_due" : "canceled";
  const periodEnd = sub.current_period_end ? new Date(sub.current_period_end * 1000) : null;
  const byId = await db()
    .select()
    .from(memberships)
    .where(eq(memberships.stripeSubscriptionId, sub.id))
    .limit(1);
  if (byId[0]) {
    await db()
      .update(memberships)
      .set({ status, currentPeriodEnd: periodEnd })
      .where(eq(memberships.id, byId[0].id));
    return;
  }
  // Subscription created outside our checkout (e.g. from the portal) — match on
  // customer + metadata so the listener keeps access.
  const md = sub.metadata || {};
  if (sub.customer && md.stationId) {
    const rows = await db()
      .select()
      .from(memberships)
      .where(and(eq(memberships.stripeCustomerId, sub.customer), eq(memberships.stationId, md.stationId)))
      .limit(1);
    if (rows[0]) {
      await db()
        .update(memberships)
        .set({ status, currentPeriodEnd: periodEnd, stripeSubscriptionId: sub.id })
        .where(eq(memberships.id, rows[0].id));
    }
  }
}

/** Memberships for one user across all stations (dashboard "my memberships"). */
export async function userMemberships(userId: string) {
  return await db()
    .select({
      id: memberships.id,
      stationId: memberships.stationId,
      status: memberships.status,
      stationName: stations.name,
      stationSlug: stations.slug,
      tierName: membershipTiers.name,
      priceCents: membershipTiers.priceCents,
      currentPeriodEnd: memberships.currentPeriodEnd,
    })
    .from(memberships)
    .innerJoin(stations, eq(memberships.stationId, stations.id))
    .leftJoin(membershipTiers, eq(memberships.tierId, membershipTiers.id))
    .where(eq(memberships.userId, userId));
}
