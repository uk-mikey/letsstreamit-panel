import Link from "next/link";
import { requireAdmin } from "@/lib/auth";
import { auditActions, auditLabel, listAudit } from "@/lib/audit";

export const dynamic = "force-dynamic";

/**
 * Admin → Audit: the whole install's change trail (src/lib/audit.ts).
 *
 * The per-station view lives on that station's Health tab, where an owner looks
 * for "who changed my password". This one is for the host: every station, one
 * filter, newest first — the page a support ticket is answered from.
 */
export default async function AdminAuditPage({
  searchParams,
}: {
  searchParams: Promise<{ action?: string; station?: string }>;
}) {
  const admin = await requireAdmin();
  void admin;
  const { action, station } = await searchParams;
  // A station filter is only ever a real id: passing junk to a uuid comparison is
  // a database error, and "this page throws on a bad query string" is a bug even
  // when the caller is an admin.
  const stationId = station && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(station) ? station : undefined;
  const [rows, actions] = await Promise.all([
    listAudit({ action: action || undefined, stationId, limit: 300 }),
    auditActions(),
  ]);

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight">
            <span aria-hidden className="text-xl leading-none">📋</span>
            Audit trail
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-muted">
            Changes made through the panel, with the account and station they belong to. Deleting a
            station deletes its rows with it — the absence is the record.
          </p>
        </div>
        <span className="text-xs uppercase tracking-widest text-muted">{rows.length} entries</span>
      </header>

      <form className="card flex flex-wrap items-end gap-3 p-4" method="get">
        <label>
          <span className="mb-1 block text-sm font-semibold">Action</span>
          <select name="action" className="input" defaultValue={action ?? ""}>
            <option value="">Everything</option>
            {actions.map((name) => (
              <option key={name} value={name}>
                {auditLabel(name)}
              </option>
            ))}
          </select>
        </label>
        <button className="btn btn-primary !py-1.5 !text-sm" type="submit">
          Filter
        </button>
        {action || stationId ? (
          <Link className="text-sm text-muted underline" href="/admin/audit">
            Clear
          </Link>
        ) : null}
      </form>

      <div className="card overflow-x-auto p-6">
        <table className="data w-full">
          <thead>
            <tr>
              <th>When</th>
              <th>Station</th>
              <th>Who</th>
              <th>Action</th>
              <th>Detail</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <td className="whitespace-nowrap text-sm text-muted">{new Date(row.createdAt).toLocaleString()}</td>
                <td className="max-w-[14rem] truncate">
                  <Link className="hover:underline" href={`/dashboard/stations/${row.stationId}/health`}>
                    {row.stationName}
                  </Link>
                </td>
                <td>{row.actorName}</td>
                <td className="whitespace-nowrap text-sm">{auditLabel(row.action)}</td>
                <td className="max-w-xl truncate text-sm text-muted">{row.detail}</td>
              </tr>
            ))}
            {rows.length === 0 ? (
              <tr>
                <td colSpan={5} className="text-muted">
                  Nothing recorded yet.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}
