import Link from "next/link";
import { revalidatePath } from "next/cache";
import { requireStationOwner } from "@/lib/stations";
import { deleteDownload, listDownloads, setDownloadStatus } from "@/lib/downloads";
import { formatBytes } from "@/lib/media-guard";
import {
  MAX_DOWNLOADS_PER_STATION,
  MAX_DOWNLOADS_PER_USER,
  MAX_DOWNLOAD_BYTES,
} from "@/lib/site-shared";
import { HeadingIcon } from "@/components/heading-icon";

export const dynamic = "force-dynamic";

/**
 * Downloads tab: everything listeners have uploaded, including the mixes the
 * owner has hidden.
 *
 * The section is a public upload endpoint behind a sign-in, so this is where it
 * gets curated — hide (reversible, and the mix stays listed for its uploader in
 * this tab) or delete (removes the row *and* the file). Deleting asks first, via
 * a `?confirm=<id>` round trip rather than a browser dialog, so the action needs
 * no client JavaScript.
 */
export default async function StationDownloadsPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ confirm?: string }>;
}) {
  const { id } = await params;
  const { confirm } = await searchParams;
  const { st } = await requireStationOwner(id);
  const rows = await listDownloads(st.id, { owner: true, limit: 200 });
  const back = `/dashboard/stations/${st.id}/downloads`;
  const totalBytes = rows.reduce((sum, row) => sum + row.sizeBytes, 0);
  const hidden = rows.filter((row) => row.status !== "visible").length;

  async function setVisibility(formData: FormData) {
    "use server";
    const { st: s } = await requireStationOwner(id);
    const downloadId = String(formData.get("downloadId") || "");
    const status = String(formData.get("status") || "") === "hidden" ? "hidden" : "visible";
    if (downloadId) await setDownloadStatus(s.id, downloadId, status);
    revalidatePath(back);
  }

  async function remove(formData: FormData) {
    "use server";
    const { st: s } = await requireStationOwner(id);
    const downloadId = String(formData.get("downloadId") || "");
    if (downloadId) await deleteDownload(s.id, downloadId);
    revalidatePath(back);
  }

  return (
    <div className="space-y-6">
      <div className="card p-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-bold">
              <HeadingIcon icon="⬇️" />
              Listener downloads
            </h2>
            <p className="mt-1 max-w-2xl text-sm text-muted">
              Mixes listeners uploaded to your DJ website&rsquo;s downloads section. Uploads are audio
              only (up to {formatBytes(MAX_DOWNLOAD_BYTES)} each, {MAX_DOWNLOADS_PER_USER} per account
              and {MAX_DOWNLOADS_PER_STATION} per station). Hiding one takes it off the site
              immediately without deleting it; the uploader keeps seeing it as theirs.
            </p>
          </div>
          {st.slug ? (
            <Link
              href={`/s/${st.slug}/site`}
              target="_blank"
              className="btn btn-ghost"
            >
              View site ↗
            </Link>
          ) : null}
        </div>
        <div className="mt-4 flex flex-wrap gap-4 text-sm">
          <span>
            <span className="text-muted">Uploads:</span> <strong>{rows.length}</strong>
          </span>
          <span>
            <span className="text-muted">On disk:</span> <strong>{formatBytes(totalBytes)}</strong>
          </span>
          <span>
            <span className="text-muted">Hidden:</span> <strong>{hidden}</strong>
          </span>
        </div>
      </div>

      <div className="card p-6">
        {rows.length === 0 ? (
          <p className="text-sm text-muted">
            No mixes yet. Share your DJ website &mdash; listeners with an account can upload their own
            sets there, and they land here.
          </p>
        ) : (
          <table className="data">
            <thead>
              <tr>
                <th>Mix</th>
                <th>Uploader</th>
                <th>Size</th>
                <th>Uploaded</th>
                <th>Downloads</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td>
                    <div className="font-semibold">{row.title}</div>
                    <div className="text-xs text-muted">{row.fileName}</div>
                    {row.description ? (
                      <div className="mt-1 max-w-md text-xs text-muted">{row.description}</div>
                    ) : null}
                  </td>
                  <td className="text-sm">{row.uploaderName || "Anonymous"}</td>
                  <td className="text-sm">{formatBytes(row.sizeBytes)}</td>
                  <td className="text-sm">
                    {new Date(row.createdAt).toLocaleDateString(undefined, {
                      year: "numeric",
                      month: "short",
                      day: "numeric",
                    })}
                  </td>
                  <td className="text-sm">{row.downloads}</td>
                  <td>
                    <span className={`badge ${row.status === "visible" ? "badge-ok" : "badge-stopped"}`}>
                      {row.status}
                    </span>
                  </td>
                  <td>
                    <div className="flex flex-wrap items-center justify-end gap-2">
                      <a
                        className="btn btn-ghost"
                        href={`/api/stations/${st.id}/downloads/${row.id}/file`}
                      >
                        Check
                      </a>
                      <form action={setVisibility}>
                        <input type="hidden" name="downloadId" value={row.id} />
                        <input
                          type="hidden"
                          name="status"
                          value={row.status === "visible" ? "hidden" : "visible"}
                        />
                        <button className="btn btn-ghost" type="submit">
                          {row.status === "visible" ? "Hide" : "Restore"}
                        </button>
                      </form>
                      {confirm === row.id ? (
                        <form action={remove} className="flex items-center gap-2">
                          <input type="hidden" name="downloadId" value={row.id} />
                          <button className="btn btn-danger" type="submit">
                            Delete the file
                          </button>
                          <Link href={back} className="btn btn-ghost">
                            Cancel
                          </Link>
                        </form>
                      ) : (
                        <Link href={`${back}?confirm=${row.id}`} className="btn btn-ghost">
                          Delete
                        </Link>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
