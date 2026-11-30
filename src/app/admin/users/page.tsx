import { requireAdmin } from "@/lib/auth";
import { AdminUsersTable } from "@/components/admin-users";

export const dynamic = "force-dynamic";

export default async function AdminUsersPage() {
  await requireAdmin();
  return (
    <div className="space-y-6">
      <div>
        <h1 className="flex items-center gap-2.5 text-3xl font-bold tracking-tight">
          <span aria-hidden className="text-2xl leading-none">👥</span>
          Users
        </h1>
        <p className="mt-1 text-sm text-muted">
          Change roles, assign the streaming server an account&apos;s stations run on, suspend
          accounts, inspect activity.
        </p>
      </div>
      <AdminUsersTable />
    </div>
  );
}
