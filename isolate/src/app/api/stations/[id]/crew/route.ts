import { NextRequest } from "next/server";
import { headers } from "next/headers";
import { isResponse } from "@/lib/auth";
import { requireStationApi } from "@/lib/stations";
import { inviteCrew, listCrew, removeCrew } from "@/lib/crew";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The crew list is owned by the station owner (and site admins). */
async function ownerContext(id: string) {
  return requireStationApi(id, { owner: true });
}

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await ownerContext(id);
  if (isResponse(access)) return access;
  return Response.json({ crew: await listCrew(access.st.id) });
}

/**
 * Invite a DJ by email. An address that already has an account is on the crew
 * immediately; anything else returns a one-time link the owner can hand over
 * (the panel is self-hosted — there is no guarantee mail is configured).
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await ownerContext(id);
  if (isResponse(access)) return access;

  let body: { email?: unknown };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  if (typeof body.email !== "string")
    return Response.json({ error: "Enter the DJ's email address." }, { status: 400 });

  const result = await inviteCrew({
    stationId: access.st.id,
    email: body.email,
    invitedBy: access.user.id,
  });
  if (!result.ok) return Response.json({ error: result.error }, { status: 400 });

  let inviteUrl: string | null = null;
  if (result.inviteToken) {
    const h = await headers();
    const host = h.get("x-forwarded-host") || h.get("host") || "localhost";
    const proto = h.get("x-forwarded-proto") || "http";
    inviteUrl = `${proto}://${host}/dashboard/crew/accept?token=${encodeURIComponent(result.inviteToken)}`;
  }
  return Response.json({ member: result.member, inviteUrl }, { status: 201 });
}

/** Remove a crew member (`?crewId=`). */
export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await ownerContext(id);
  if (isResponse(access)) return access;

  const crewId = new URL(req.url).searchParams.get("crewId") ?? "";
  if (!UUID_RE.test(crewId))
    return Response.json({ error: "Invalid crew id." }, { status: 400 });

  const removed = await removeCrew(access.st.id, crewId);
  if (!removed)
    return Response.json({ error: "That DJ is no longer on this station." }, { status: 404 });
  return Response.json({ ok: true });
}
