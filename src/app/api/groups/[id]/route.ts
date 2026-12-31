import { NextRequest } from "next/server";
import { isResponse, requireUserApi } from "@/lib/auth";
import { deleteGroup, updateGroup } from "@/lib/station-groups";

export const dynamic = "force-dynamic";

/** Rename a group, change its stations or pick its main station. */
export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  let body: Record<string, unknown>;
  try {
    const input: unknown = await req.json();
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid body");
    body = input as Record<string, unknown>;
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  const result = await updateGroup(user.id, id, {
    name: body.name,
    mainStationId: body.mainStationId,
    stationIds: body.stationIds,
  });
  if (!result.ok) {
    return Response.json({ error: result.error }, { status: result.error === "Group not found." ? 404 : 400 });
  }
  return Response.json({ ok: true });
}

export async function DELETE(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  const result = await deleteGroup(user.id, id);
  if (!result.ok) return Response.json({ error: result.error }, { status: 404 });
  return Response.json({ ok: true });
}
