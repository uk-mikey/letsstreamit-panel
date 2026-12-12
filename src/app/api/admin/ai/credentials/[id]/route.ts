import { NextRequest } from "next/server";
import { isResponse, requireUserApi } from "@/lib/auth";
import { adminDeleteAiCredential } from "@/lib/ai-assistant";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Remove an account's AI key — for support, or when a key must be revoked now. */
export async function DELETE(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  if (user.role !== "admin") return Response.json({ error: "Administrators only." }, { status: 403 });
  const { id } = await ctx.params;
  const removed = await adminDeleteAiCredential(id);
  if (!removed) return Response.json({ error: "That key does not exist." }, { status: 404 });
  return Response.json({ ok: true });
}
