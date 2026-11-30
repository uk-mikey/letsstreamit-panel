import { asc, eq } from "drizzle-orm";
import { requireStation } from "@/lib/stations";
import { db } from "@/lib/db";
import { mediaFiles } from "@/lib/schema";
import { mediaDir } from "@/lib/streams";
import { MAX_UPLOAD_BYTES, mediaBudget } from "@/lib/media-guard";
import { MediaLibrary } from "@/components/media-library";
import { LibraryQc } from "@/components/library-qc";
import { LibraryImport } from "@/components/library-import";
import { qcAvailable, qcSummary } from "@/lib/library-qc";
import { HeadingIcon } from "@/components/heading-icon";

export const dynamic = "force-dynamic";

/** Media tab: upload, search, rename, download and delete this station's tracks. */
export default async function StationMediaPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const { st } = await requireStation(id);

  const [files, budget, qc, qcReady] = await Promise.all([
    db()
      .select()
      .from(mediaFiles)
      .where(eq(mediaFiles.stationId, st.id))
      .orderBy(asc(mediaFiles.createdAt)),
    // Same budget the upload route enforces — including this station's own disk
    // allocation — so the number shown is the number that will stop an upload.
    mediaBudget(mediaDir(st.id), st.diskQuotaMb),
    // What the file-level check found last time (src/lib/library-qc.ts).
    qcSummary(st.id),
    qcAvailable(),
  ]);

  return (
    <div className="space-y-6">
      <LibraryQc stationId={st.id} initialSummary={qc} available={qcReady} />
      <div className="card p-6">
      <div className="flex items-center justify-between">
        <h2 className="flex items-center gap-2 font-bold">
          <HeadingIcon icon="🎵" />
          Media library
        </h2>
        <span className="text-xs text-muted">{files.length} tracks</span>
      </div>
        <div className="mt-4">
          <MediaLibrary
            stationId={st.id}
            initialFiles={files}
            quota={{
              usedBytes: budget.usedBytes,
              limitBytes: budget.quotaBytes,
              freeBytes: budget.freeBytes,
              fileLimitBytes: MAX_UPLOAD_BYTES,
            }}
          />
        </div>
      </div>
      {/* Bulk import for a library that is already on disk (FTP copy or an M3U
          exported from another panel), with duplicates skipped. */}
      <LibraryImport stationId={st.id} />
    </div>
  );
}
