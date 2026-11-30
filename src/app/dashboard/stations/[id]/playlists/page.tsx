import { asc, eq, inArray } from "drizzle-orm";
import { requireStation } from "@/lib/stations";
import { db } from "@/lib/db";
import { mediaFiles, playlistItems, playlists } from "@/lib/schema";
import { PlaylistManager } from "@/components/playlist-manager";
import { HeadingIcon } from "@/components/heading-icon";

export const dynamic = "force-dynamic";

/** Playlists tab: organize this station's library into shows for AutoDJ. */
export default async function StationPlaylistsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const { st } = await requireStation(id);

  const files = await db()
    .select()
    .from(mediaFiles)
    .where(eq(mediaFiles.stationId, st.id))
    .orderBy(asc(mediaFiles.createdAt));

  const pls = await db()
    .select()
    .from(playlists)
    .where(eq(playlists.stationId, st.id))
    .orderBy(asc(playlists.createdAt));

  // Current contents per playlist — the editor pre-checks these, so a saved
  // selection is visible instead of looking like it never persisted.
  const plItems =
    pls.length === 0
      ? []
      : await db()
          .select()
          .from(playlistItems)
          .where(inArray(playlistItems.playlistId, pls.map((p) => p.id)));

  return (
    <div className="card p-6">
      <h2 className="flex items-center gap-2 font-bold">
        <HeadingIcon icon="📝" />
        Playlists
      </h2>
      <p className="mt-1 text-sm text-muted">
        AutoDJ rotates through this station&apos;s media folder. Playlists organize tracks for
        your shows: give one a <strong>Play order</strong> (In order, Shuffle or Random) and its
        tracks come out that way whenever a rotation rule plays it. <strong>Rescan</strong> re-reads
        the media folder — importing files that appeared, dropping ones whose file is gone — and
        rebuilds the AutoDJ queue from what the playlist holds now, so the change is on air at the
        next track.
      </p>
      <div className="mt-4">
        <PlaylistManager
          stationId={st.id}
          initialPlaylists={pls.map((p) => ({
            id: p.id,
            name: p.name,
            playbackMode: p.playbackMode,
            mediaIds: plItems
              .filter((i) => i.playlistId === p.id)
              .sort((a, b) => a.position - b.position)
              .map((i) => i.mediaId),
          }))}
          allFiles={files}
        />
      </div>
    </div>
  );
}
