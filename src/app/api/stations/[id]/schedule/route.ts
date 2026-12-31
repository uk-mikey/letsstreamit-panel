import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { requireStationApi, canManageStation } from "@/lib/stations";
import { openShifts, stationShows } from "@/lib/schedule";
import { validTimezone } from "@/lib/programming-shared";
import { isUuid, studioText } from "@/lib/studio-shared";

export const dynamic = "force-dynamic";

/** Actions an accepted crew member (not only the owner) may call. */
const MEMBER_ACTIONS = ["cover", "claim", "release"];

async function snapshot(stationId: string, ownerId: string, timezone: string) {
  const crew = await db().execute<{ id: string; name: string }>(sql`SELECT id, name FROM users WHERE id = ${ownerId} OR id IN (SELECT user_id FROM station_crew WHERE station_id = ${stationId} AND accepted_at IS NOT NULL) ORDER BY name`);
  const covers = await db().execute(sql`SELECT c.id, c.show_id AS "showId", c.reason, c.status, c.created_at AS "createdAt", s.title, u.name AS "replacementName" FROM show_cover_requests c JOIN shows s ON s.id = c.show_id JOIN users u ON u.id = c.replacement_id WHERE c.station_id = ${stationId} ORDER BY c.created_at DESC LIMIT 50`);
  const audit = await db().execute(sql`SELECT id, actor_name AS "actorName", action, detail, created_at AS "createdAt" FROM station_audit WHERE station_id = ${stationId} ORDER BY created_at DESC LIMIT 50`);
  return {
    timezone,
    shows: await stationShows(stationId),
    // The open shift board: slots the owner opened that no presenter has taken yet.
    openShifts: await openShifts(stationId),
    crew: crew.rows,
    covers: covers.rows,
    audit: audit.rows,
  };
}
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id);
  if (access instanceof Response) return access;
  return Response.json(await snapshot(access.st.id, access.st.userId, access.st.timezone), { headers: { "Cache-Control": "private, no-store" } });
}
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id);
  if (access instanceof Response) return access;
  let body: Record<string, unknown>;
  try {
    const input: unknown = await req.json();
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error();
    body = input as Record<string, unknown>;
  } catch { return Response.json({ error: "Invalid JSON body." }, { status: 400 }); }
  const manage = canManageStation(access.role);
  const action = body.action;
  if (!["create", "delete", "timezone", "cover", "review", "open-shift", "close-shift", "claim", "release"].includes(String(action))) return Response.json({ error: "Unknown action." }, { status: 400 });
  if (!manage && !MEMBER_ACTIONS.includes(String(action))) return Response.json({ error: "Only an owner or admin can change the weekly schedule." }, { status: 403 });
  const title = studioText(body.title, 80);
  const integer = (v: unknown, min: number, max: number) => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
  // "Open to crew" creates the slot with no presenter; otherwise a presenter is required.
  const opened = action === "create" && body.openToCrew === true;
  if ((action === "timezone" && !validTimezone(body.timezone))
    || (action === "create" && (!title || !integer(body.dayOfWeek, 0, 6) || !integer(body.startMinute, 0, 1439) || !integer(body.endMinute, 1, 1440) || Number(body.endMinute) <= Number(body.startMinute) || (!opened && !isUuid(body.userId))))
    || (["delete", "cover", "open-shift", "close-shift", "claim", "release"].includes(String(action)) && !isUuid(body.showId))
    || (action === "cover" && (!isUuid(body.replacementId) || typeof body.reason !== "string" || body.reason.length > 300))
    || (action === "review" && (!isUuid(body.coverId) || !["approved", "rejected"].includes(String(body.status))))) return Response.json({ error: "Invalid schedule fields." }, { status: 400 });
  const error = await db().transaction(async (tx) => {
    await tx.execute(sql`SELECT id FROM stations WHERE id = ${access.st.id} FOR UPDATE`);
    const member = async (userId: unknown) => {
      const rows = await tx.execute(sql`SELECT id FROM users WHERE id = ${userId} AND (id = ${access.st.userId} OR id IN (SELECT user_id FROM station_crew WHERE station_id = ${access.st.id} AND accepted_at IS NOT NULL))`);
      return rows.rows.length > 0;
    };
    let detail = "";
    if (action === "timezone") {
      await tx.execute(sql`UPDATE stations SET timezone = ${body.timezone} WHERE id = ${access.st.id}`);
      detail = `Station timezone changed to ${body.timezone}; all weekly times retain their wall-clock values.`;
    } else if (action === "create") {
      if (!opened && !await member(body.userId)) return "Assign only the station owner or an accepted crew DJ.";
      const overlaps = await tx.execute(sql`SELECT id FROM shows WHERE station_id = ${access.st.id} AND day_of_week = ${body.dayOfWeek} AND start_minute < ${body.endMinute} AND end_minute > ${body.startMinute}`);
      if (overlaps.rows.length) return "This slot overlaps an existing show. Choose another time.";
      const count = await tx.execute<{ count: number }>(sql`SELECT count(*)::int AS count FROM shows WHERE station_id = ${access.st.id}`);
      if (count.rows[0].count >= 200) return "The schedule is limited to 200 shows.";
      await tx.execute(sql`INSERT INTO shows (station_id, user_id, title, description, day_of_week, start_minute, end_minute, open_to_crew) VALUES (${access.st.id}, ${opened ? null : body.userId}, ${title}, ${typeof body.description === "string" ? body.description.slice(0, 500) : ""}, ${body.dayOfWeek}, ${body.startMinute}, ${body.endMinute}, ${opened})`);
      detail = `${title}: weekday ${body.dayOfWeek}, minutes ${body.startMinute}–${body.endMinute}, ${opened ? "open to the crew" : `DJ ${body.userId}`}.`;
    } else if (action === "delete") {
      const removed = await tx.execute<{ title: string }>(sql`DELETE FROM shows WHERE id = ${body.showId} AND station_id = ${access.st.id} RETURNING title`);
      if (!removed.rows.length) return "Show not found on this station.";
      detail = `Deleted ${removed.rows[0].title}.`;
    } else if (action === "open-shift") {
      // Releasing a slot removes its presenter and offers the time to the crew.
      const row = await tx.execute<{ title: string }>(sql`UPDATE shows SET user_id = NULL, open_to_crew = true, claimed_at = NULL WHERE id = ${body.showId} AND station_id = ${access.st.id} RETURNING title`);
      if (!row.rows.length) return "Show not found on this station.";
      // A pending cover request named a replacement for a presenter who is no longer there.
      await tx.execute(sql`UPDATE show_cover_requests SET status = 'rejected', reviewed_at = now() WHERE show_id = ${body.showId} AND station_id = ${access.st.id} AND status = 'pending'`);
      detail = `${row.rows[0].title} released to the open shift board.`;
    } else if (action === "close-shift") {
      const row = await tx.execute<{ title: string }>(sql`UPDATE shows SET open_to_crew = false WHERE id = ${body.showId} AND station_id = ${access.st.id} RETURNING title`);
      if (!row.rows.length) return "Show not found on this station.";
      detail = `${row.rows[0].title} closed to the crew.`;
    } else if (action === "claim") {
      // Lock the row: two crew members claiming at the same moment must leave one winner.
      const show = await tx.execute<{ title: string; userId: string | null; openToCrew: boolean }>(sql`SELECT title, user_id AS "userId", open_to_crew AS "openToCrew" FROM shows WHERE id = ${body.showId} AND station_id = ${access.st.id} FOR UPDATE`);
      const row = show.rows[0];
      if (!row) return "Show not found on this station.";
      if (row.userId) return "This shift was just taken.";
      if (!row.openToCrew) return "This shift is not open to the crew.";
      await tx.execute(sql`UPDATE shows SET user_id = ${access.user.id}, open_to_crew = false, claimed_at = now() WHERE id = ${body.showId} AND station_id = ${access.st.id}`);
      detail = `Claimed open shift ${row.title}.`;
    } else if (action === "release") {
      const show = await tx.execute<{ title: string; userId: string | null; openToCrew: boolean }>(sql`SELECT title, user_id AS "userId", open_to_crew AS "openToCrew" FROM shows WHERE id = ${body.showId} AND station_id = ${access.st.id} FOR UPDATE`);
      const row = show.rows[0];
      if (!row) return "Show not found on this station.";
      if (row.userId !== access.user.id) return "Only the assigned presenter can give up this shift.";
      if (row.openToCrew) return "This shift is already open to the crew.";
      await tx.execute(sql`UPDATE shows SET user_id = NULL, open_to_crew = true WHERE id = ${body.showId} AND station_id = ${access.st.id}`);
      detail = `Gave up ${row.title}; the shift is back on the open board.`;
    } else if (action === "cover") {
      const show = await tx.execute<{ userId: string | null; title: string }>(sql`SELECT user_id AS "userId", title FROM shows WHERE id = ${body.showId} AND station_id = ${access.st.id}`);
      if (!show.rows.length || (!manage && show.rows[0].userId !== access.user.id)) return "You can request cover only for a show assigned to you.";
      if (!await member(body.replacementId)) return "The replacement must be the owner or an accepted crew DJ.";
      if (show.rows[0].userId === body.replacementId) return "Choose a different presenter.";
      const pending = await tx.execute(sql`SELECT id FROM show_cover_requests WHERE show_id = ${body.showId} AND status = 'pending'`);
      if (pending.rows.length) return "This show already has a pending cover request.";
      await tx.execute(sql`INSERT INTO show_cover_requests (station_id, show_id, requested_by, replacement_id, reason) VALUES (${access.st.id}, ${body.showId}, ${access.user.id}, ${body.replacementId}, ${body.reason})`);
      detail = `Weekly reassignment requested for ${show.rows[0].title} to DJ ${body.replacementId}.`;
    } else {
      const cover = await tx.execute<{ showId: string; replacementId: string; title: string }>(sql`SELECT c.show_id AS "showId", c.replacement_id AS "replacementId", s.title FROM show_cover_requests c JOIN shows s ON s.id = c.show_id WHERE c.id = ${body.coverId} AND c.station_id = ${access.st.id} AND c.status = 'pending'`);
      if (!cover.rows.length) return "Pending request not found.";
      const c = cover.rows[0];
      if (body.status === "approved") {
        if (!await member(c.replacementId)) return "The replacement no longer has station access.";
        await tx.execute(sql`UPDATE shows SET user_id = ${c.replacementId} WHERE id = ${c.showId} AND station_id = ${access.st.id}`);
      }
      await tx.execute(sql`UPDATE show_cover_requests SET status = ${body.status}, reviewed_at = now() WHERE id = ${body.coverId}`);
      detail = `${body.status}: weekly reassignment of ${c.title} to DJ ${c.replacementId}.`;
    }
    await tx.execute(sql`INSERT INTO station_audit (station_id, actor_id, actor_name, action, detail) VALUES (${access.st.id}, ${access.user.id}, ${access.user.name || "Crew"}, ${`schedule.${action}`}, ${detail})`);
    return null;
  });
  if (error) return Response.json({ error }, { status: 409 });
  return Response.json({ ok: true });
}
