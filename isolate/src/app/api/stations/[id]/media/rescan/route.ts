import { NextRequest } from "next/server";
import { isResponse } from "@/lib/auth";
import { requireStationApi } from "@/lib/stations";
import { mediaSyncMessage, syncStationMediaWithDisk } from "@/lib/media-sync";
import { refreshRotation } from "@/lib/rotation";
import { syncStationMedia } from "@/lib/search";

/**
 * POST /api/stations/[id]/media/rescan — re-read the station's media folder.
 *
 * The library's `GET` already reconciles the database with disk, but that only
 * helps when someone opens the Media tab, and it says nothing about a station
 * that is already on air. This is the deliberate version an operator presses
 * after dropping files in over FTP: it imports the files that appeared, drops
 * the rows whose file is gone, rebuilds the AutoDJ's rotation queue so the new
 * tracks can actually be picked (Liquidsoap reloads `rotation.m3u` on its own,
 * so no restart is needed) and refreshes the search index.
 *
 * `added`/`removed`/`scanned` come straight from the reconciliation, so the
 * button reports what really happened rather than that "a scan ran".
 */
export async function POST(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  // The library is shared with the station's DJ crew.
  const access = await requireStationApi(id);
  if (isResponse(access)) return access;
  const st = access.st;

  const result = await syncStationMediaWithDisk(st.id);

  // A video station has no AutoDJ file to rotate, so there is no queue to
  // rebuild. A failure here must not lose the scan that already succeeded.
  if (st.kind === "audio") {
    try {
      await refreshRotation(st);
    } catch (err) {
      console.error("[media] rotation refresh after rescan failed:", (err as Error).message);
    }
  }

  // Instant search (feature 5): the new rows have to be searchable, and a
  // failed sync is only logged — the scheduler reindexes hourly regardless.
  void syncStationMedia(st.id).catch(() => {});

  return Response.json({ ok: true, ...result, message: mediaSyncMessage(result) });
}
