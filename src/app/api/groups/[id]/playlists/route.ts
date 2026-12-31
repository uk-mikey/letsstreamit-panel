import { NextRequest } from "next/server";
import { isResponse, requireUserApi } from "@/lib/auth";
import { memberPlaylists } from "@/lib/station-groups";

export const dynamic = "force-dynamic";

/**
 * Playlists of one member station of a group — the picker for "copy a
 * playlist". Owner-only like every other groups route (checked in the lib).
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  const stationId = new URL(req.url).searchParams.get("stationId") || "";
  const result = await memberPlaylists(user.id, id, stationId);
  if (!result.ok) return Response.json({ error: result.error }, { status: 404 });
  return Response.json({ playlists: result.playlists }, { headers: { "Cache-Control": "private, no-store" } });
}
