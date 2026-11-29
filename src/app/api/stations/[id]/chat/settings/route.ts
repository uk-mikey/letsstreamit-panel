import { NextRequest } from "next/server";
import { canManageStation, requireStationApi } from "@/lib/stations";
import { setChatSettings } from "@/lib/chat";

export const dynamic = "force-dynamic";

/**
 * PUT the station's shoutbox switches.
 *
 * A radio's owner decides whether there is a box at all, whether new shouts
 * appear immediately or wait for them, how slow a visitor must go, and what name
 * the station posts under. `setChatSettings` clamps and normalises each value, so
 * an out-of-band number is stored as the nearest legal one rather than refused.
 */
export async function PUT(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id);
  if (access instanceof Response) return access;
  if (!canManageStation(access.role)) {
    return Response.json({ error: "Only the station's owner can change its shoutbox." }, { status: 403 });
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
  } catch {
    return Response.json({ error: "Invalid JSON." }, { status: 400 });
  }

  const settings = await setChatSettings(access.st.id, body);
  if (!settings) return Response.json({ error: "Nothing to change." }, { status: 400 });

  return Response.json({ settings }, { headers: { "cache-control": "private, no-store" } });
}
