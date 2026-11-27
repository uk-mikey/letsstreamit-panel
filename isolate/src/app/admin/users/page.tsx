import { requireAdmin } from "@/lib/auth";
import { AdminUsersTable } from "@/components/admin-users";

export const dynamic = "force-dynamic";

export default async function AdminUsersPage() {
  await requireAdmin();
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Users</h1>
        <p className="mt-1 text-sm text-muted">Change roles, suspend accounts, inspect activity.</p>
      </div>
      <AdminUsersTable />
    </div>
  );
}
