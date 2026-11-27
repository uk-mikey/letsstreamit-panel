import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

/**
 * The provisioning key and its modules moved to Admin → Integrations (the
 * "Billing panels" section) — one place for every credential the panel holds.
 * Kept as a redirect for existing links.
 */
export default function AdminProvisioningSettingsPage() {
  redirect("/admin/integrations#billing");
}
