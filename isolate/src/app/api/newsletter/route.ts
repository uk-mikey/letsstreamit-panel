import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { newsletterConfigured, newsletterProvider, subscribe } from "@/lib/newsletter";
import { guardAbuse, flag } from "@/lib/fingerprint";
import { clientIp } from "@/lib/turnstile";
import { capture } from "@/lib/analytics";
import { readJsonBody } from "@/lib/request-body";

/**
 * Newsletter signup (feature 8) — the form on a station's public page.
 * The provider (beehiiv or Buttondown) owns the list; the panel keeps an audit
 * row and reports clearly when no provider is configured.
 */
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!newsletterConfigured()) {
    return Response.json(
      { error: "The newsletter is not configured yet — add a beehiiv or Buttondown key in Admin → Integrations." },
      { status: 503 }
    );
  }

  // Public form: bounded before parsing (src/lib/request-body.ts).
  const read = await readJsonBody<{ email?: string; stationId?: string; slug?: string; fingerprintRequestId?: string }>(req);
  if (!read.ok) return read.response;
  const body = read.body;

  const email = (body.email || "").trim();
  if (email === "") return Response.json({ error: "Enter your email address." }, { status: 400 });

  const station = body.stationId
    ? (await db().select().from(stations).where(eq(stations.id, body.stationId)).limit(1))[0]
    : body.slug
      ? (await db().select().from(stations).where(eq(stations.slug, body.slug)).limit(1))[0]
      : undefined;

  // Feature 13: the same abuse guard that protects requests and the message forms.
  const guard = await guardAbuse({
    kind: "signup",
    stationId: station?.id ?? null,
    // The one implementation of "whose request is this" — see clientIp.
    ip: clientIp(req.headers),
    userAgent: req.headers.get("user-agent"),
    requestId: body.fingerprintRequestId ?? null,
    limit: 6,
    windowMs: 30 * 60_000,
  });
  if (!guard.allowed) return Response.json({ error: guard.reason }, { status: 429 });

  const result = await subscribe({
    email,
    stationId: station?.id ?? null,
    stationName: station?.name ?? null,
    source: station ? `station:${station.slug ?? station.id}` : "panel",
    referringSite: req.headers.get("referer"),
  });

  if (!result.ok) {
    return Response.json({ error: result.error || "Could not subscribe that address." }, { status: 502 });
  }

  if (!result.duplicate) {
    await flag({ kind: "signup", stationId: station?.id ?? null, hash: guard.visitorHash, reason: "subscribed" });
    void capture("newsletter_subscribed", email, {
      stationId: station?.id ?? null,
      stationName: station?.name ?? null,
      provider: newsletterProvider(),
    });
  }

  return Response.json({
    ok: true,
    duplicate: Boolean(result.duplicate),
    provider: result.provider,
    message: result.duplicate
      ? "You are already on the list — see you in the next issue."
      : "You're on the list. Watch your inbox for the next issue.",
  });
}
