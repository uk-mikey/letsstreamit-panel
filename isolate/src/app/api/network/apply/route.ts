import { NextRequest } from "next/server";
import { isResponse, requireUserApi } from "@/lib/auth";
import { canManageStation, stationAccess } from "@/lib/stations";
import { applyTemplate, type TemplateKind } from "@/lib/network";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Copy a schedule or a rotation from one station to others (src/lib/network.ts).
 *
 * The caller must be able to manage every station involved — the source included,
 * because its template is being read, and the targets because their rows are
 * replaced. A crew member who can operate one station cannot overwrite another
 * station's programming with it.
 */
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

  const sourceId = String(body.sourceId || "");
  const kind: TemplateKind | null =
    body.kind === "schedule" || body.kind === "rotation" ? body.kind : null;
  const targetIds = Array.isArray(body.targetIds)
    ? [...new Set(body.targetIds.filter((v): v is string => typeof v === "string" && UUID.test(v)))].slice(0, 10)
    : [];
  if (!UUID.test(sourceId) || !kind || targetIds.length === 0) {
    return Response.json({ error: "A source station, a template kind and at least one target are required." }, { status: 400 });
  }
  if (targetIds.includes(sourceId)) {
    return Response.json({ error: "The source station cannot also be a target." }, { status: 400 });
  }

  const source = await stationAccess(user, sourceId);
  if (!source || !canManageStation(source.role)) {
    return Response.json({ error: "Station not found." }, { status: 404 });
  }
  for (const id of targetIds) {
    const target = await stationAccess(user, id);
    if (!target || !canManageStation(target.role)) {
      return Response.json({ error: "One of the target stations is not yours to change." }, { status: 403 });
    }
  }

  const results = await applyTemplate(sourceId, targetIds, kind);
  return Response.json({ ok: true, kind, results });
}
