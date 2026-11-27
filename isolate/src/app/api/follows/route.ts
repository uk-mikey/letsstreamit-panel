import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { isResponse, requireUserApi } from "@/lib/auth";
import { db } from "@/lib/db";
import { artistFollows, stationFollows, stations } from "@/lib/schema";

/**
 * Listener follows (feature 10) — follow a station for show reminders, or an
 * artist to be notified when they come up on air. Signed-in listeners only;
 * delivery goes through the notification layer (Knock) or the local log.
 */
export async function GET(req: NextRequest) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;
  const stationId = new URL(req.url).searchParams.get("stationId");

  const [stationsFollowed, artists] = await Promise.all([
    db()
      .select({
        stationId: stationFollows.stationId,
        name: stations.name,
        slug: stations.slug,
        notifyShows: stationFollows.notifyShows,
      })
      .from(stationFollows)
      .innerJoin(stations, eq(stationFollows.stationId, stations.id))
      .where(eq(stationFollows.userId, user.id)),
    db().select().from(artistFollows).where(eq(artistFollows.userId, user.id)),
  ]);

  return Response.json({
    stations: stationsFollowed,
    artists: artists.map((a) => a.artist),
    followingThisStation: stationId ? stationsFollowed.some((s) => s.stationId === stationId) : undefined,
  });
}

export async function POST(req: NextRequest) {
  const user = await requireUserApi();
  if (isResponse(user)) return user;

  let body: { kind?: string; stationId?: string; artist?: string; on?: boolean };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  const on = body.on !== false;

  if (body.kind === "station") {
    const stationId = String(body.stationId || "");
    const rows = await db().select().from(stations).where(eq(stations.id, stationId)).limit(1);
    if (!rows[0]) return Response.json({ error: "Station not found." }, { status: 404 });

    if (on) {
      await db()
        .insert(stationFollows)
        .values({ userId: user.id, stationId })
        .onConflictDoNothing();
    } else {
      await db()
        .delete(stationFollows)
        .where(and(eq(stationFollows.userId, user.id), eq(stationFollows.stationId, stationId)));
    }
    return Response.json({ ok: true, following: on });
  }

  if (body.kind === "artist") {
    const artist = String(body.artist || "").trim().slice(0, 120);
    if (!artist) return Response.json({ error: "Artist is required." }, { status: 400 });
    if (on) {
      await db()
        .insert(artistFollows)
        .values({ userId: user.id, artist })
        .onConflictDoNothing();
    } else {
      await db()
        .delete(artistFollows)
        .where(and(eq(artistFollows.userId, user.id), eq(artistFollows.artist, artist)));
    }
    return Response.json({ ok: true, following: on });
  }

  return Response.json({ error: "Unknown follow kind." }, { status: 400 });
}
