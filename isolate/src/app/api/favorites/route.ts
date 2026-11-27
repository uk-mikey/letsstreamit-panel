import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { requireUserApi } from "@/lib/auth";
import { trackKey } from "@/lib/radio-tools-shared";
import { isUuid } from "@/lib/studio-shared";
export const dynamic = "force-dynamic";
export async function GET() {
 const user = await requireUserApi(); if (user instanceof Response) return user;
 const rows = await db().execute(sql`SELECT station_id AS "stationId", title, artist, track_key AS "key" FROM track_favorites WHERE user_id = ${user.id} ORDER BY created_at DESC LIMIT 500`);
 return Response.json({ favorites: rows.rows }, { headers: { "Cache-Control": "private, no-store" } });
}
export async function POST(req: Request) {
 const user = await requireUserApi(); if (user instanceof Response) return user;
 let b: Record<string, unknown>; try { b = await req.json(); } catch { return Response.json({ error: "Invalid JSON." }, { status: 400 }); }
 if (!b || !isUuid(b.stationId) || typeof b.title !== "string" || !b.title.trim() || b.title.length > 200 || typeof b.artist !== "string" || b.artist.length > 200 || typeof b.on !== "boolean") return Response.json({ error: "Invalid favorite fields." }, { status: 400 });
 const title = b.title.trim(), artist = b.artist.trim(), key = trackKey(title, artist);
 const error = await db().transaction(async (tx) => {
  await tx.execute(sql`SELECT id FROM users WHERE id = ${user.id} FOR UPDATE`);
  if (!b.on) { await tx.execute(sql`DELETE FROM track_favorites WHERE user_id = ${user.id} AND station_id = ${b.stationId} AND track_key = ${key}`); return; }
  const st = await tx.execute(sql`SELECT id FROM stations WHERE id = ${b.stationId}`); if (!st.rows.length) return "Station not found.";
  const count = await tx.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM track_favorites WHERE user_id = ${user.id}`);
  if (count.rows[0].n >= 500) return "Favorites limit reached (500).";
  await tx.execute(sql`INSERT INTO track_favorites(user_id, station_id, track_key, title, artist) VALUES (${user.id}, ${b.stationId}, ${key}, ${title}, ${artist}) ON CONFLICT DO NOTHING`);
 });
 if (error) return Response.json({ error }, { status: 409 });
 return Response.json({ ok: true });
}
