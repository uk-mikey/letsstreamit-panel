import { NextRequest } from "next/server";
import { isResponse, requireUserApi } from "@/lib/auth";
import { createGroup, listGroups, ownedStations } from "@/lib/station-groups";

export const dynamic = "force-dynamic";

/**
 * Station groups (src/lib/station-groups.ts).
 *
 * GET lists the caller's groups and the stations they own — the only stations
 * a group may contain. POST creates a group.
 */
export async function GET() {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  const [groups, stations] = await Promise.all([listGroups(user.id), ownedStations(user.id)]);
  return Response.json({ groups, stations }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(req: NextRequest) {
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
  const result = await createGroup(user.id, { name: body.name, stationIds: body.stationIds });
  if (!result.ok) return Response.json({ error: result.error }, { status: 400 });
  return Response.json({ ok: true, groupId: result.groupId }, { status: 201 });
}
