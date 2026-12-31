import { NextRequest } from "next/server";
import { isResponse, requireUserApi } from "@/lib/auth";
import { applyPlaylist, applyRelay, applyRotation, applySchedule } from "@/lib/station-groups";

export const dynamic = "force-dynamic";

/**
 * Apply one programming action to every other member of a group:
 *   playlist — copy a playlist from a source member (matched by file name)
 *   schedule — copy the source member's weekly schedule
 *   rotation — copy the source member's rotation rules
 *   relay    — point the other members' backup stream at the main station
 *
 * Every check (group ownership, station ownership, membership) is made inside
 * src/lib/station-groups.ts; this route only reads the request body.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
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

  const action = body.action;
  const sourceStationId = typeof body.sourceStationId === "string" ? body.sourceStationId : "";
  const playlistId = typeof body.playlistId === "string" ? body.playlistId : "";
  const mainStationId = typeof body.mainStationId === "string" ? body.mainStationId : undefined;

  let result: Awaited<ReturnType<typeof applyPlaylist>>;
  if (action === "playlist") {
    result = await applyPlaylist(user.id, id, sourceStationId, playlistId);
  } else if (action === "schedule") {
    result = await applySchedule(user.id, id, sourceStationId);
  } else if (action === "rotation") {
    result = await applyRotation(user.id, id, sourceStationId);
  } else if (action === "relay") {
    result = await applyRelay(user.id, id, mainStationId);
  } else {
    return Response.json({ error: "Unknown action." }, { status: 400 });
  }

  if (!result.ok) {
    const status = result.error === "Group not found." || result.error === "Playlist not found on that station." ? 404 : 400;
    return Response.json({ error: result.error }, { status });
  }
  return Response.json({ results: result.results });
}
