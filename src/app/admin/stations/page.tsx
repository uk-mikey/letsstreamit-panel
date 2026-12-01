import Link from "next/link";
import { requireAdmin } from "@/lib/auth";
import { AdminStationsTable } from "@/components/admin-stations";

export const dynamic = "force-dynamic";

export default async function AdminStationsPage() {
  await requireAdmin();
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2.5 text-3xl font-bold tracking-tight">
            <span aria-hidden className="text-2xl leading-none">📡</span>
            All stations
          </h1>
          <p className="mt-1 text-sm text-muted">
            Every station on the server — manage, start, stop, inspect and delete from anywhere.
          </p>
        </div>
        <Link href="/admin/stations/new" className="btn btn-primary !py-1.5 !text-sm">
          + New station
        </Link>
      </div>
      <AdminStationsTable />
    </div>
  );
}
