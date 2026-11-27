import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { getCurrentUser, requireUserApi, isResponse } from "@/lib/auth";
import { requireStationApi } from "@/lib/stations";
import { isUuid, studioText } from "@/lib/studio-shared";
export const dynamic = "force-dynamic";
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
 const { id } = await ctx.params;
 if (!isUuid(id)) return Response.json({ error: "Station not found." }, { status: 404 });
 const st = await db().execute(sql`SELECT id FROM stations WHERE id = ${id}`);
 if (!st.rows.length) return Response.json({ error: "Station not found." }, { status: 404 });
 const user = await getCurrentUser();
 const polls = await db().execute<{ id: string; question: string; options: string[]; closed: boolean }>(sql`SELECT id, question, options, closed FROM station_polls WHERE station_id = ${id} ORDER BY closed, created_at DESC LIMIT 5`);
 const result = [];
 for (const poll of polls.rows) {
  const votes = await db().execute<{ option: number; count: number }>(sql`SELECT option_index AS option, count(*)::int AS count FROM poll_votes WHERE poll_id = ${poll.id} GROUP BY option_index`);
  const own = user ? await db().execute<{ option: number }>(sql`SELECT option_index AS option FROM poll_votes WHERE poll_id = ${poll.id} AND user_id = ${user.id}`) : null;
  result.push({ ...poll, counts: poll.options.map((_, i) => votes.rows.find((v) => v.option === i)?.count || 0), voted: own?.rows[0]?.option ?? null });
 }
 return Response.json({ polls: result, signedIn: !!user }, { headers: { "Cache-Control": "private, no-store" } });
}
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
 const { id } = await ctx.params;
 if (!isUuid(id)) return Response.json({ error: "Station not found." }, { status: 404 });
 let body: Record<string, unknown>;
 try { const raw = await req.json(); if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(); body = raw; } catch { return Response.json({ error: "Invalid JSON body." }, { status: 400 }); }
 if (body.action === "vote") {
  const user = await requireUserApi(); if (isResponse(user)) return user;
  if (!isUuid(body.pollId) || typeof body.option !== "number" || !Number.isInteger(body.option)) return Response.json({ error: "Choose a valid option." }, { status: 400 });
  const error = await db().transaction(async (tx) => {
   const polls = await tx.execute<{ options: string[]; closed: boolean }>(sql`SELECT options, closed FROM station_polls WHERE id = ${body.pollId} AND station_id = ${id} FOR UPDATE`);
   const poll = polls.rows[0];
   if (!poll || poll.closed) return "This poll is closed or unavailable.";
   if (Number(body.option) < 0 || Number(body.option) >= poll.options.length) return "Invalid option.";
   const vote = await tx.execute(sql`INSERT INTO poll_votes (poll_id,user_id,option_index) VALUES (${body.pollId},${user.id},${body.option}) ON CONFLICT DO NOTHING RETURNING poll_id`);
   return vote.rows.length ? null : "You have already voted in this poll.";
  });
  return error ? Response.json({ error }, { status: 409 }) : Response.json({ ok: true });
 }
 const access = await requireStationApi(id, { owner: true }); if (access instanceof Response) return access;
 if (body.action === "close" && isUuid(body.pollId)) {
  const closed = await db().execute(sql`UPDATE station_polls SET closed = true WHERE id = ${body.pollId} AND station_id = ${id} RETURNING id`);
  return closed.rows.length ? Response.json({ ok: true }) : Response.json({ error: "Poll not found." }, { status: 404 });
 }
 const question = studioText(body.question, 200);
 const options = Array.isArray(body.options) ? body.options.map((v) => studioText(v, 80)) : [];
 if (body.action !== "create" || !question || options.length < 2 || options.length > 6 || options.some((v) => !v) || new Set(options.map((v) => v?.toLowerCase())).size !== options.length) return Response.json({ error: "Provide a question and 2–6 distinct options, each at most 80 characters." }, { status: 400 });
 const error = await db().transaction(async (tx) => {
  await tx.execute(sql`SELECT id FROM stations WHERE id = ${id} FOR UPDATE`);
  const active = await tx.execute(sql`SELECT id FROM station_polls WHERE station_id = ${id} AND NOT closed`);
  if (active.rows.length) return "Close the active poll before creating another.";
  await tx.execute(sql`INSERT INTO station_polls (station_id,question,options) VALUES (${id},${question},${JSON.stringify(options)}::jsonb)`);
  return null;
 });
 return error ? Response.json({ error }, { status: 409 }) : Response.json({ ok: true }, { status: 201 });
}
