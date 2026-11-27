import { createHmac, timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "./db";
import { integrationValue } from "./integration-env";
import { shows, stations, tips } from "./schema";

/**
 * Tips & donations (F14) via Stripe Checkout — dependency-free: the Stripe
 * REST API over fetch keeps the panel install small and air-gap friendly
 * (tips simply show "not configured" when no keys are set).
 *
 * Credentials (Admin → Integrations; a server environment variable of the same
 * name wins over the saved value):
 *   STRIPE_SECRET_KEY          sk_…            — server-side only
 *   STRIPE_WEBHOOK_SECRET      whsec_…         — verifies checkout.session.completed
 *   NEXT_PUBLIC_BASE_URL       https://…       — success/cancel return URLs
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

export type TipInput = {
  stationId: string;
  showId?: string | null;
  amountCents: number;
  supporterName?: string;
  message?: string;
};

/**
 * Create a pending tip and a Stripe Checkout Session for it.
 * Returns the session URL to redirect the supporter to.
 */
export async function createTipCheckout(input: TipInput): Promise<{ url: string } | { error: string }> {
  if (!stripeConfigured()) return { error: "Tips are not configured on this server yet." };
  const { amountCents } = input;
  if (!Number.isInteger(amountCents) || amountCents < 50 || amountCents > 1_000_000) {
    return { error: "Tip amount must be between $0.50 and $10,000." };
  }

  const stRows = await db().select().from(stations).where(eq(stations.id, input.stationId));
  const st = stRows[0];
  if (!st) return { error: "Station not found." };

  const base = process.env.NEXT_PUBLIC_BASE_URL || "";
  const [tip] = await db()
    .insert(tips)
    .values({
      stationId: input.stationId,
      showId: input.showId ?? null,
      amountCents,
      supporterName: (input.supporterName || "").slice(0, 80),
      message: (input.message || "").slice(0, 300),
      status: "pending",
    })
    .returning();

  const params = new URLSearchParams({
    mode: "payment",
    "line_items[0][quantity]": "1",
    "line_items[0][price_data][currency]": "usd",
    "line_items[0][price_data][unit_amount]": String(amountCents),
    "line_items[0][price_data][product_data][name]": `Tip for ${st.name}`,
    success_url: `${base}/s/${st.slug || st.id}?tip=thanks`,
    cancel_url: `${base}/s/${st.slug || st.id}`,
    "metadata[tipId]": tip.id,
    "metadata[stationId]": st.id,
    client_reference_id: tip.id,
  });

  try {
    const res = await fetch(`${API}/checkout/sessions`, {
      method: "POST",
      headers: auth(),
      body: params,
      signal: AbortSignal.timeout(10_000),
    });
    const data = (await res.json()) as { url?: string; error?: { message?: string } };
    if (!res.ok || !data.url) {
      await db().update(tips).set({ status: "refunded" }).where(eq(tips.id, tip.id));
      return { error: data.error?.message || "Could not start checkout." };
    }
    await db().update(tips).set({ stripeSessionId: tip.id }).where(eq(tips.id, tip.id));
    return { url: data.url };
  } catch (err) {
    return { error: (err as Error).message };
  }
}

/**
 * Verify a Stripe webhook signature (t=…,v1=… header) against the raw body.
 * Stripe signs `${timestamp}.${payload}` with the webhook secret (HMAC-SHA256).
 */
export function verifyStripeSignature(rawBody: string, header: string | null, secret: string): boolean {
  if (!header) return false;
  const parts = Object.fromEntries(
    header.split(",").map((kv) => kv.split("=", 2) as [string, string])
  );
  const t = parts.t;
  const v1 = parts.v1;
  if (!t || !v1) return false;
  // Reject replays older than 5 minutes.
  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  const expected = createHmac("sha256", secret).update(`${t}.${rawBody}`).digest("hex");
  try {
    return timingSafeEqual(Buffer.from(expected), Buffer.from(v1));
  } catch {
    return false;
  }
}

/** Mark a tip paid (called from the verified webhook route). */
export async function markTipPaid(tipId: string): Promise<void> {
  await db().update(tips).set({ status: "paid" }).where(eq(tips.id, tipId));
}

/** Tips leaderboard for a station. */
export async function stationTips(stationId: string, limit = 20) {
  return await db()
    .select({
      id: tips.id,
      amountCents: tips.amountCents,
      supporterName: tips.supporterName,
      message: tips.message,
      status: tips.status,
      showTitle: shows.title,
      createdAt: tips.createdAt,
    })
    .from(tips)
    .leftJoin(shows, eq(tips.showId, shows.id))
    .where(eq(tips.stationId, stationId))
    .orderBy(tips.createdAt)
    .limit(limit);
}
