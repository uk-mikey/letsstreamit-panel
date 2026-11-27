import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { requireStationApi, canManageStation } from "@/lib/stations";
import { isHandoverStatus, isUuid, studioText, type Handover, type StudioCue } from "@/lib/studio-shared";

export const dynamic = "force-dynamic";
async function state(id: string) {
  const handovers = await db().execute<Handover>(sql`
    SELECT h.id, h.user_id AS "userId", h.title, h.status, u.name AS author, h.created_at AS "createdAt"
    FROM studio_handovers h JOIN users u ON u.id = h.user_id
    WHERE h.station_id = ${id} AND h.status <> 'completed' ORDER BY h.created_at, h.id LIMIT 50
  `);
  const cues = await db().execute<StudioCue>(sql`
    SELECT id, author, body, created_at AS "createdAt" FROM studio_cues
    WHERE station_id = ${id} AND created_at >= now() - interval '7 days' ORDER BY created_at DESC, id DESC LIMIT 50
  `);
  return { handovers: handovers.rows, cues: cues.rows.reverse() };
}
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id);
  if (access instanceof Response) return access;
  return Response.json(await state(access.st.id), { headers: { "Cache-Control": "private, no-store" } });
}
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id);
  if (access instanceof Response) return access;
  let body: Record<string, unknown>;
  try {
    const raw: unknown = await req.json();
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid body");
    body = raw as Record<string, unknown>;
  } catch { return Response.json({ error: "Invalid JSON body." }, { status: 400 }); }
  const title = studioText(body.title, 120);
  const cue = studioText(body.body, 400);
  if ((body.action === "join" && !title) || (body.action === "cue" && !cue) || (body.action === "status" && (!isUuid(body.id) || !isHandoverStatus(body.status))) || !["join", "cue", "status"].includes(String(body.action))) {
    return Response.json({ error: "Invalid studio action or fields." }, { status: 400 });
  }
  const error = await db().transaction(async (tx) => {
    // Serialize per station to keep queue and rate limits valid under concurrent requests.
    await tx.execute(sql`SELECT id FROM stations WHERE id = ${access.st.id} FOR UPDATE`);
    if (body.action === "join") {
      const existing = await tx.execute(sql`SELECT id FROM studio_handovers WHERE station_id = ${access.st.id} AND status <> 'completed'`);
      if (existing.rows.length >= 50) return "The queue is full.";
      const own = await tx.execute(sql`SELECT id FROM studio_handovers WHERE station_id = ${access.st.id} AND user_id = ${access.user.id} AND status <> 'completed'`);
      if (own.rows.length) return "You already have an active handover.";
      await tx.execute(sql`INSERT INTO studio_handovers (station_id, user_id, title) VALUES (${access.st.id}, ${access.user.id}, ${title})`);
    } else if (body.action === "cue") {
      const recent = await tx.execute(sql`SELECT id FROM studio_cues WHERE station_id = ${access.st.id} AND user_id = ${access.user.id} AND created_at > now() - interval '1 minute'`);
      if (recent.rows.length >= 12) return "Please wait before sending more cues.";
      await tx.execute(sql`INSERT INTO studio_cues (station_id, user_id, author, body) VALUES (${access.st.id}, ${access.user.id}, ${access.user.name || "Crew"}, ${cue})`);
      await tx.execute(sql`DELETE FROM studio_cues WHERE station_id = ${access.st.id} AND created_at < now() - interval '7 days'`);
    } else {
      const result = await tx.execute(sql`
        UPDATE studio_handovers SET status = ${body.status}, updated_at = now()
        WHERE id = ${body.id} AND station_id = ${access.st.id} AND status <> 'completed'
        AND (${canManageStation(access.role)} OR user_id = ${access.user.id}) RETURNING id
      `);
      if (!result.rows.length) return "Handover not found or not yours to update.";
      await tx.execute(sql`DELETE FROM studio_handovers WHERE station_id = ${access.st.id} AND status = 'completed' AND updated_at < now() - interval '7 days'`);
    }
    return null;
  });
  if (error) return Response.json({ error }, { status: 409 });
  return Response.json(await state(access.st.id), { headers: { "Cache-Control": "private, no-store" } });
}
