import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { integrationValue } from "@/lib/integration-env";
import { tips } from "@/lib/schema";
import { markTipPaid, verifyStripeSignature } from "@/lib/tips";
import { applyMembershipCheckout, applySubscriptionUpdate } from "@/lib/memberships";
import { notify } from "@/lib/notify";
import { readTextBody, WEBHOOK_BODY_LIMIT } from "@/lib/request-body";

/**
 * Stripe webhook — tips (F14) and listener memberships (feature 1). Verifies
 * the signature against the raw body, then applies the event. Configure the
 * endpoint in Stripe as POST /api/webhooks/stripe, and paste its signing secret
 * into Admin → Integrations → Payments.
 */
type StripeEvent = {
  type?: string;
  data?: {
    object?: {
      metadata?: Record<string, string>;
      customer?: string;
      subscription?: string;
      id?: string;
      status?: string;
      current_period_end?: number;
    };
  };
};

export async function POST(req: NextRequest) {
  // Signature verification needs the raw body, so the cap is applied while
  // reading it — an oversized payload is a 413 before Stripe's HMAC is computed.
  const read = await readTextBody(req, WEBHOOK_BODY_LIMIT);
  if (!read.ok) return read.response;
  const raw = read.body;
  const secret = integrationValue("STRIPE_WEBHOOK_SECRET");
  if (!secret) {
    return Response.json({ error: "Stripe webhooks are not configured." }, { status: 503 });
  }
  if (!verifyStripeSignature(raw, req.headers.get("stripe-signature"), secret)) {
    return Response.json({ error: "Invalid signature." }, { status: 400 });
  }

  let event: StripeEvent;
  try {
    event = JSON.parse(raw) as StripeEvent;
  } catch {
    return Response.json({ error: "Invalid payload." }, { status: 400 });
  }

  const object = event.data?.object;

  try {
    if (event.type === "checkout.session.completed" && object) {
      const md = object.metadata || {};
      if (md.kind === "membership") {
        await applyMembershipCheckout(object);
        if (md.userId) {
          await notify("membership_started", {
            recipientId: md.userId,
            recipientLabel: md.userId,
            data: { stationId: md.stationId, tierId: md.tierId },
          });
        }
      } else if (md.tipId) {
        const rows = await db().select({ id: tips.id }).from(tips).where(eq(tips.id, md.tipId)).limit(1);
        if (rows[0]) await markTipPaid(md.tipId);
      }
    }

    if (
      event.type === "customer.subscription.created" ||
      event.type === "customer.subscription.updated" ||
      event.type === "customer.subscription.deleted"
    ) {
      await applySubscriptionUpdate(object || {});
    }
  } catch (err) {
    // A failed sync must surface in Stripe's dashboard as a 500 so it retries.
    return Response.json({ error: (err as Error).message }, { status: 500 });
  }

  return Response.json({ ok: true });
}
