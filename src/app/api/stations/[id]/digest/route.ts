import { NextRequest } from "next/server";
import { isResponse } from "@/lib/auth";
import { requireStationApi } from "@/lib/stations";
import {
  digestAudience,
  digestPreview,
  digestSettings,
  saveDigestSettings,
  sendDigest,
  sendRightsReport,
  weekdayIndex,
} from "@/lib/digest";
import { mailTransport } from "@/lib/mailer";

export const dynamic = "force-dynamic";

/**
 * The station's scheduled email (src/lib/digest.ts) — the weekly listener digest
 * and the monthly rights report.
 *
 * GET  → settings, audience size, what would be sent, and whether mail is live
 * POST → action: save | send-test | send-now | rights-test
 *
 * Owner-only: both emails either go to the station's subscribers or carry the
 * station's numbers, and neither is a crew member's to send.
 */
export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id, { owner: true });
  if (isResponse(access)) return access;
  const [settings, audience, preview, mail] = await Promise.all([
    digestSettings(access.st.id),
    digestAudience(access.st.id),
    digestPreview(access.st.id),
    mailTransport(),
  ]);
  return Response.json({
    settings,
    audience,
    preview,
    mail: { mode: mail.mode, from: mail.from },
    weekday: weekdayIndex(new Date()),
  });
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id, { owner: true });
  if (isResponse(access)) return access;

  let body: Record<string, unknown>;
  try {
    const input: unknown = await req.json();
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid body");
    body = input as Record<string, unknown>;
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  const action = String(body.action || "");

  if (action === "save") {
    const settings = await saveDigestSettings(access.st.id, {
      digestEnabled: body.digestEnabled === undefined ? undefined : Boolean(body.digestEnabled),
      digestDay: body.digestDay === undefined ? undefined : Number(body.digestDay),
      digestHour: body.digestHour === undefined ? undefined : Number(body.digestHour),
      aiSummary: body.aiSummary === undefined ? undefined : Boolean(body.aiSummary),
      rightsEnabled: body.rightsEnabled === undefined ? undefined : Boolean(body.rightsEnabled),
    });
    return Response.json({ ok: true, settings });
  }

  if (action === "send-test") {
    // Always to the owner, never to an address in the request: a test button
    // must not become a way to mail a stranger from the station's account.
    const result = await sendDigest(access.st.id, { to: access.user.email });
    if (result.sent === 0) return Response.json({ error: result.skipped ?? "Nothing was sent." }, { status: 400 });
    return Response.json({ ok: true, sent: result.sent, mode: result.outcome?.mode ?? "console" });
  }

  if (action === "send-now") {
    const result = await sendDigest(access.st.id);
    if (result.sent === 0) return Response.json({ error: result.skipped ?? "Nothing was sent." }, { status: 400 });
    return Response.json({ ok: true, sent: result.sent, mode: result.outcome?.mode ?? "console" });
  }

  if (action === "rights-test") {
    const result = await sendRightsReport(access.st.id, { to: access.user.email });
    if (!result.sent) return Response.json({ error: result.skipped ?? "Nothing was sent." }, { status: 400 });
    return Response.json({ ok: true, plays: result.plays });
  }

  return Response.json({ error: "Unknown action." }, { status: 400 });
}
