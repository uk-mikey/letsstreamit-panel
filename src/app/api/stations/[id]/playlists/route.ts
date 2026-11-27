import { NextRequest } from "next/server";
import { and, asc, eq, inArray } from "drizzle-orm";
import { isResponse } from "@/lib/auth";
import { requireStationApi } from "@/lib/stations";
import { db } from "@/lib/db";
import { mediaFiles, playlistItems, playlists } from "@/lib/schema";
import { PLAYLIST_MODES, parsePlaylistMode } from "@/lib/rotation-shared";
import { refreshRotationFor } from "@/lib/rotation";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Rebuild the AutoDJ queue after a change to a playlist, so a saved selection or
 * a new play order reaches the engine now: the queued window is replaced rather
 * than appended to, because the operator has just changed what should play next
 * and waiting for the tracks already queued to drain would take an hour of the
 * old programming. Video stations have no AutoDJ file to build. Best effort — a
 * failure here must never lose the save that already happened.
 */
async function rebuildQueue(st: { id: string; kind: string }): Promise<void> {
  if (st.kind !== "audio") return;
  await refreshRotationFor(st.id, { rebuild: true });
}

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id);
  if (isResponse(access)) return access;
  const st = access.st;

  const pls = await db()
    .select()
    .from(playlists)
    .where(eq(playlists.stationId, st.id))
    .orderBy(asc(playlists.createdAt));

  const allItems =
    pls.length === 0
      ? []
      : await db()
          .select()
          .from(playlistItems)
          .where(
            inArray(
              playlistItems.playlistId,
              pls.map((p) => p.id)
            )
          );

  const mediaIds = [...new Set(allItems.map((i) => i.mediaId))];
  const media =
    mediaIds.length === 0
      ? []
      : await db().select().from(mediaFiles).where(inArray(mediaFiles.id, mediaIds));
  const mediaMap = new Map(media.map((m) => [m.id, m]));

  return Response.json({
    playlists: pls.map((p) => ({
      ...p,
      items: allItems
        .filter((i) => i.playlistId === p.id)
        .sort((a, b) => a.position - b.position)
        .map((i) => ({ position: i.position, media: mediaMap.get(i.mediaId) ?? null }))
        .filter((i) => i.media !== null),
    })),
  });
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id);
  if (isResponse(access)) return access;
  const st = access.st;

  let body: { name?: string };
  try {
    body = await req.json();
  } catch {
    body = {};
  }
  const name = (body.name || "").trim();
  if (!name || name.length > 60)
    return Response.json({ error: "Playlist name must be 1-60 characters." }, { status: 400 });

  const [row] = await db()
    .insert(playlists)
    .values({ stationId: st.id, name })
    .returning();
  return Response.json({ playlist: row }, { status: 201 });
}

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id);
  if (isResponse(access)) return access;
  const st = access.st;

  let body: { playlistId?: string; name?: string; mediaIds?: string[]; playbackMode?: unknown };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  if (!body.playlistId) return Response.json({ error: "playlistId required." }, { status: 400 });
  if (
    body.playbackMode !== undefined &&
    !(PLAYLIST_MODES as readonly unknown[]).includes(body.playbackMode)
  ) {
    // Silent coercion would look like the setting saved when it did not.
    return Response.json(
      { error: `Play order must be one of: ${PLAYLIST_MODES.map((m) => m || "(rotation decides)").join(", ")}.` },
      { status: 400 }
    );
  }
  if (
    Array.isArray(body.mediaIds) &&
    body.mediaIds.some((m) => typeof m !== "string" || !UUID_RE.test(m))
  ) {
    // A non-UUID reaching the uuid column crashes the query (22P02); this
    // route used to answer with a bare 500 instead of a usable error.
    return Response.json({ error: "Invalid media id in selection." }, { status: 400 });
  }

  try {
    const pls = await db()
      .select()
      .from(playlists)
      .where(and(eq(playlists.id, body.playlistId), eq(playlists.stationId, st.id)))
      .limit(1);
    if (!pls[0]) return Response.json({ error: "Playlist not found." }, { status: 404 });

    if (typeof body.name === "string") {
      const name = body.name.trim();
      if (!name || name.length > 60)
        return Response.json({ error: "Playlist name must be 1-60 characters." }, { status: 400 });
      await db().update(playlists).set({ name }).where(eq(playlists.id, pls[0].id));
    }

    if (body.playbackMode !== undefined) {
      await db()
        .update(playlists)
        .set({ playbackMode: parsePlaylistMode(body.playbackMode) })
        .where(eq(playlists.id, pls[0].id));
    }

    if (Array.isArray(body.mediaIds)) {
      // replace items wholesale (ordered) — media must exist AND belong to
      // this station (the filter was missing, so foreign tracks were accepted)
      await db().delete(playlistItems).where(eq(playlistItems.playlistId, pls[0].id));
      if (body.mediaIds.length > 0) {
        const valid = await db()
          .select({ id: mediaFiles.id })
          .from(mediaFiles)
          .where(and(inArray(mediaFiles.id, body.mediaIds), eq(mediaFiles.stationId, st.id)));
        const validIds = new Set(valid.map((v) => v.id));
        const ordered = body.mediaIds.filter((mid) => validIds.has(mid));
        if (ordered.length > 0) {
          await db().insert(playlistItems).values(
            ordered.map((mid, idx) => ({ playlistId: pls[0].id, mediaId: mid, position: idx }))
          );
        }
      }
    }

    await rebuildQueue(st);
    return Response.json({ ok: true });
  } catch (err) {
    console.error("[playlists] save failed:", err);
    return Response.json({ error: "Could not save the playlist." }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id);
  if (isResponse(access)) return access;
  const st = access.st;

  let body: { playlistId?: string };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  if (!body.playlistId) return Response.json({ error: "playlistId required." }, { status: 400 });

  await db()
    .delete(playlists)
    .where(and(eq(playlists.id, body.playlistId), eq(playlists.stationId, st.id)));
  // Its rotation rules cascade away with it, so the queue that was built from
  // them has to be rebuilt too.
  await rebuildQueue(st);
  return Response.json({ ok: true });
}
