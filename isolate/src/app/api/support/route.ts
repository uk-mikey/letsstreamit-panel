import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { stations } from "@/lib/schema";
import { raiseConversation, supportConfigured } from "@/lib/support";
import { guardAbuse, flag } from "@/lib/fingerprint";
import { clientIp } from "@/lib/turnstile";
import { readJsonBody } from "@/lib/request-body";

/**
 * Support (feature 6) — the "Contact us" form on the public pages. Creates a
 * Chatwoot conversation with the station name attached, so listener mail and DJ
 * mail can be triaged separately. Falls back to a clear 503 when no inbox is
 * configured, which the widget hides anyway.
 */
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!supportConfigured()) {
    return Response.json(
      { error: "Support is not configured yet — add the Chatwoot URL and inbox id in Admin → Integrations." },
      { status: 503 }
    );
  }

  // Public form: bounded before parsing (src/lib/request-body.ts).
  const read = await readJsonBody<{
    email?: string;
    name?: string;
    message?: string;
    stationId?: string;
    fingerprintRequestId?: string;
  }>(req);
  if (!read.ok) return read.response;
  const body = read.body;

  const email = (body.email || "").trim();
  const message = (body.message || "").trim().slice(0, 4000);
  if (email === "" || message === "") {
    return Response.json({ error: "An email address and a message are required." }, { status: 400 });
  }

  const station = body.stationId
    ? (await db().select().from(stations).where(eq(stations.id, body.stationId)).limit(1))[0]
    : undefined;

  const guard = await guardAbuse({
    kind: "chat",
    stationId: station?.id ?? null,
    // The one implementation of "whose request is this" — see clientIp.
    ip: clientIp(req.headers),
    userAgent: req.headers.get("user-agent"),
    requestId: body.fingerprintRequestId ?? null,
    limit: 8,
    windowMs: 30 * 60_000,
  });
  if (!guard.allowed) return Response.json({ error: guard.reason }, { status: 429 });

  const result = await raiseConversation({
    email,
    name: body.name?.trim() || undefined,
    message,
    station: station?.name ?? null,
  });
  if (!result.ok) {
    return Response.json({ error: result.error || "Could not open a conversation." }, { status: 502 });
  }

  await flag({ kind: "chat", stationId: station?.id ?? null, hash: guard.visitorHash, reason: "support" });
  return Response.json({
    ok: true,
    conversationId: result.conversationId,
    message: "Thanks — we've got your message and will reply by email.",
  });
}
