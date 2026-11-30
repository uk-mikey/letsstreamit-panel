import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth";
import { createBackup, deleteBackup, listBackups } from "@/lib/backups";
import { SettingsTabs } from "@/components/settings-tabs";
import { BackupWizard } from "@/components/backup-wizard";
import { HeadingIcon } from "@/components/heading-icon";

export const dynamic = "force-dynamic";

/** Backups tab (F19): export the panel database to a downloadable JSON file. */
export default async function AdminBackupsPage() {
  await requireAdmin();
  const rows = await listBackups();
  const back = "/admin/settings/backups";

  async function makeBackup() {
    "use server";
    await requireAdmin();
    await createBackup();
    revalidatePath(back);
  }

  async function removeBackup(formData: FormData) {
    "use server";
    await requireAdmin();
    const id = String(formData.get("id") || "");
    if (id) await deleteBackup(id);
    revalidatePath(back);
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <h1 className="flex items-center gap-2.5 text-3xl font-bold tracking-tight">
          <span aria-hidden className="text-2xl leading-none">⚙️</span>
          Server settings
        </h1>
        <p className="mt-1 text-sm text-muted">
          Backups — a JSON export of every station, user, playlist and setting. Media files stay on
          disk and are referenced by path.
        </p>
      </div>
      <SettingsTabs />
      <BackupWizard />
      <div className="card p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-bold"><HeadingIcon icon="🗄️" />Legacy exports (download only)</h2>
            <p className="mt-1 text-sm text-muted">
              Stored in the panel&apos;s <span className="code">backups/</span> data folder.
            </p>
          </div>
          <form action={makeBackup}>
            <button className="btn btn-primary" type="submit">Create backup</button>
          </form>
        </div>
        <div className="mt-4 overflow-x-auto">
          <table className="data w-full">
            <thead>
              <tr>
                <th>File</th>
                <th>Size</th>
                <th>Created</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {rows.map((b) => (
                <tr key={b.id}>
                  <td className="code">{b.filename}</td>
                  <td>{(b.sizeBytes / 1024).toFixed(1)} KB</td>
                  <td className="text-sm text-muted">{new Date(b.createdAt).toLocaleString()}</td>
                  <td>
                    <div className="flex justify-end gap-1.5">
                      <a
                        className="btn btn-ghost !py-1 !text-xs"
                        href={`/api/admin/backups?download=${encodeURIComponent(b.filename)}`}
                      >
                        Download
                      </a>
                      <form action={removeBackup}>
                        <input type="hidden" name="id" value={b.id} />
                        <button className="btn btn-danger !py-1 !text-xs" type="submit">Delete</button>
                      </form>
                    </div>
                  </td>
                </tr>
              ))}
              {rows.length === 0 ? (
                <tr><td colSpan={4} className="text-muted">No backups yet.</td></tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
