import { NextRequest } from "next/server";
import { and, asc, eq, inArray } from "drizzle-orm";
import path from "node:path";
import { isResponse } from "@/lib/auth";
import { requireStationApi } from "@/lib/stations";
import { db } from "@/lib/db";
import { mediaFiles, playlistItems, playlists } from "@/lib/schema";
import { mediaSyncMessage, syncStationMediaWithDisk, type MediaSyncResult } from "@/lib/media-sync";
import { playlistModeLabel, parsePlaylistMode } from "@/lib/rotation-shared";
import { queuedTracks, refreshRotation } from "@/lib/rotation";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * POST /api/stations/[id]/playlists/rescan — the Playlists tab's **Rescan**.
 *
 * The media folder is not written only by the panel (FTP, files copied in by
 * hand, tracks removed outside it), and a playlist holds ids from a library that
 * can move underneath it. This is the deliberate pass an operator presses when a
 * playlist and the folder have drifted apart:
 *
 *   1. reconcile the library with disk (`syncStationMediaWithDisk`) — new files
 *      are imported, rows whose file is gone are dropped, and a playlist's items
 *      pointing at a dropped row cascade away with it;
 *   2. report what this playlist holds *now*, so "12 tracks" is a fact and not a
 *      count of rows that no longer exist;
 *   3. rebuild the AutoDJ's rotation queue so the queue on air is the one those
 *      tracks say it should be. The engine watches `rotation.m3u` and takes its
 *      new head at the next track boundary, so nothing is restarted to make a
 *      rescan take effect.
 *
 * `playlistId` is optional: without it the library is reconciled and the queue
 * rebuilt for the whole station (the same pass the media tab's Rescan runs, plus
 * the playlist report for none). Like the media tab, crew members may run it.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const access = await requireStationApi(id);
  if (isResponse(access)) return access;
  const st = access.st;

  let body: { playlistId?: unknown } = {};
  try {
    body = await req.json();
  } catch {
    /* the body is optional */
  }
  if (body.playlistId !== undefined && typeof body.playlistId !== "string") {
    return Response.json({ error: "playlistId must be a string." }, { status: 400 });
  }
  if (typeof body.playlistId === "string" && !UUID_RE.test(body.playlistId)) {
    return Response.json({ error: "Invalid playlist id." }, { status: 400 });
  }

  const sync: MediaSyncResult = await syncStationMediaWithDisk(st.id);

  let playlist: {
    id: string;
    name: string;
    playOrder: string;
    tracks: number;
    /** Items still pointing at a track that is not in the library any more. */
    missing: number;
  } | null = null;

  if (typeof body.playlistId === "string") {
    const rows = await db()
      .select()
      .from(playlists)
      .where(and(eq(playlists.id, body.playlistId), eq(playlists.stationId, st.id)))
      .limit(1);
    if (!rows[0]) return Response.json({ error: "Playlist not found." }, { status: 404 });

    const items = await db()
      .select()
      .from(playlistItems)
      .where(eq(playlistItems.playlistId, rows[0].id))
      .orderBy(asc(playlistItems.position));
    const ids = items.map((i) => i.mediaId);
    const present =
      ids.length === 0
        ? []
        : await db().select({ id: mediaFiles.id }).from(mediaFiles).where(inArray(mediaFiles.id, ids));
    const here = new Set(present.map((m) => m.id));
    playlist = {
      id: rows[0].id,
      name: rows[0].name,
      playOrder: playlistModeLabel(parsePlaylistMode(rows[0].playbackMode)),
      tracks: ids.filter((mid) => here.has(mid)).length,
      missing: ids.filter((mid) => !here.has(mid)).length,
    };
  }

  // Video stations have no AutoDJ file to rotate, and a failure here must not
  // lose the scan that already succeeded.
  if (st.kind === "audio") {
    try {
      // A rebuild, not a top-up: pressing Rescan means "play what this playlist
      // holds now", which has to replace the queued window rather than wait for
      // the twenty tracks already queued to drain.
      await refreshRotation(st, { rebuild: true });
    } catch (err) {
      console.error("[playlists] rotation refresh after rescan failed:", (err as Error).message);
    }
  }

  const queue = queuedTracks(st);
  const next = queue[0] ? path.basename(queue[0]) : "";
  const parts = [mediaSyncMessage(sync)];
  if (playlist) {
    parts.push(
      `“${playlist.name}” holds ${playlist.tracks} track${playlist.tracks === 1 ? "" : "s"}` +
        (playlist.missing > 0 ? ` (${playlist.missing} no longer in the library)` : "") +
        ` · play order: ${playlist.playOrder}.`
    );
  }
  parts.push(
    queue.length === 0
      ? "AutoDJ queue is empty — add tracks to the library and rescan again."
      : `AutoDJ queue rebuilt: ${queue.length} track${queue.length === 1 ? "" : "s"} queued, next “${next}”.`
  );

  return Response.json({
    ok: true,
    ...sync,
    playlist,
    queueLength: queue.length,
    next,
    queue: queue.slice(0, 10),
    message: parts.join(" "),
  });
}
